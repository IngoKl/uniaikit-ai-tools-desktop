import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import type { createFakeDocuments } from "@/platform/fakeDocuments";
import { mockServer, renderApp } from "@/test/renderApp";

const base = MOCK_PLATFORM_URL;

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

async function openEditor() {
  const app = await renderApp({ path: "/editor" });
  const text = await screen.findByRole("textbox", { name: "Text von Notizblock" });
  return { ...app, text: text as HTMLTextAreaElement };
}

function select(textarea: HTMLTextAreaElement, from: number, to: number) {
  textarea.focus();
  textarea.setSelectionRange(from, to);
  fireEvent.select(textarea);
}

/** The fields of every writing run the app starts. */
function captureWritingRuns() {
  const sent: { text: string; fields: Record<string, unknown> }[] = [];
  mockServer.use(
    http.post(`${base}/api/v1/runs/`, async ({ request }) => {
      const form = await request.clone().formData();
      const fields = form.get("fields");
      if (form.get("tool_id") === "schreibassistenz-v1") {
        sent.push({
          text: String(form.get("text") ?? ""),
          fields: JSON.parse(
            typeof fields === "string" ? fields : ((await fields?.text()) ?? "{}"),
          ),
        });
      }
      return undefined;
    }),
  );
  return sent;
}

describe("Texteditor", () => {
  it("is in the navigation while the platform offers it", async () => {
    await renderApp({ path: "/" });
    expect(await screen.findByRole("tab", { name: "Texteditor" })).toBeInTheDocument();
  });

  it("is not offered while the switch is off", async () => {
    mockServer.use(
      http.get(`${base}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, editor: false },
        }),
      ),
    );
    await renderApp({ path: "/" });
    await screen.findByRole("tab", { name: "Werkzeuge" });
    expect(screen.queryByRole("tab", { name: "Texteditor" })).not.toBeInTheDocument();
  });

  it("corrects a selection with the platform's writing tool and replaces it", async () => {
    const user = userEvent.setup();
    const sent = captureWritingRuns();
    const { text } = await openEditor();
    await user.type(text, "Hallo. Teh meeting is on monday. Bis bald.");
    select(text, 7, 32);

    await user.click(screen.getByRole("button", { name: /KI-Hilfe/ }));
    const panel = await screen.findByRole("region", { name: "KI-Hilfe" });
    expect(within(panel).getByText("Für den markierten Text (25 Zeichen)")).toBeInTheDocument();
    // The tasks are the server's labels.
    await user.click(
      within(panel).getByRole("button", { name: "Rechtschreibung und Grammatik korrigieren" }),
    );

    await within(panel).findByRole("button", { name: "Ersetzen" });
    const suggestion = within(panel).getByRole("region", { name: "Vorschlag" });
    // A correction shows its changes first.
    const changes = within(panel).getByRole("switch", { name: "Änderungen zeigen" });
    expect(changes).toBeChecked();
    expect(suggestion.querySelector("del")).toHaveTextContent("Teh");
    expect(suggestion.querySelector("ins")).toHaveTextContent("The");
    await user.click(changes);
    expect(suggestion).toHaveTextContent(/^The meeting is on Monday\.$/);
    expect(within(panel).getByText(/hat ein Modell erzeugt/)).toBeInTheDocument();

    expect(sent).toEqual([
      {
        text: "Teh meeting is on monday.",
        fields: expect.objectContaining({
          aktion: "korrigieren",
          text_davor: "Hallo. ",
          text_danach: " Bis bald.",
        }),
      },
    ]);
    expect(sent[0]?.text.length).toBe(25);

    await user.click(within(panel).getByRole("button", { name: "Ersetzen" }));
    expect(text.value).toBe("Hallo. The meeting is on Monday. Bis bald.");
    // The new text stays selected for the next task.
    expect(text.value.slice(text.selectionStart, text.selectionEnd)).toBe(
      "The meeting is on Monday.",
    );
  });

  it("continues the text at the caret", async () => {
    const user = userEvent.setup();
    const { text } = await openEditor();
    await user.type(text, "Wir planen das Seminar.");
    select(text, text.value.length, text.value.length);
    await user.keyboard("{Control>}{Alt>}k{/Alt}{/Control}");

    const panel = await screen.findByRole("region", { name: "KI-Hilfe" });
    expect(within(panel).getByRole("button", { name: "Kürzen" })).toBeDisabled();
    await user.click(within(panel).getByRole("button", { name: "Weiterschreiben" }));
    await user.click(await within(panel).findByRole("button", { name: "Einfügen" }));
    expect(text.value).toBe(
      "Wir planen das Seminar. Am Ende des Semesters werten wir die Erfahrungen gemeinsam aus.",
    );
  });

  it("says that the AI help could not be stopped, and leaves Stopp there", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${base}/api/v1/runs/:runId/events/`, () => new Promise<never>(() => {})),
      http.post(`${base}/api/v1/runs/:runId/cancel/`, () =>
        HttpResponse.json(
          { success: false, error: "server_error", detail: "Kurz nicht erreichbar." },
          { status: 503 },
        ),
      ),
    );
    const { text } = await openEditor();
    await user.type(text, "Wir planen das Seminar.");
    await user.click(await screen.findByRole("button", { name: /KI-Hilfe/ }));
    const panel = await screen.findByRole("region", { name: "KI-Hilfe" });
    await user.click(within(panel).getByRole("button", { name: "Weiterschreiben" }));

    await user.click(await within(panel).findByRole("button", { name: "Stopp" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Kurz nicht erreichbar.");
    expect(within(panel).getByRole("button", { name: "Stopp" })).toBeVisible();
  });

  it("opens the AI help over the preview with the shortcut as with the button", async () => {
    const user = userEvent.setup();
    const { text } = await openEditor();
    await user.type(text, "Wir planen das Seminar.");
    await user.click(await screen.findByRole("button", { name: /KI-Hilfe/ }));
    await screen.findByRole("region", { name: "KI-Hilfe" });
    await user.click(screen.getByRole("button", { name: "Vorschau" }));
    expect(screen.queryByRole("region", { name: "KI-Hilfe" })).not.toBeInTheDocument();

    await user.keyboard("{Control>}{Alt>}k{/Alt}{/Control}");
    expect(await screen.findByRole("region", { name: "KI-Hilfe" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Text von Notizblock" })).toBeInTheDocument();

    await user.keyboard("{Control>}{Alt>}k{/Alt}{/Control}");
    expect(screen.queryByRole("region", { name: "KI-Hilfe" })).not.toBeInTheDocument();

    // From inside the panel the shortcut closes it and focus goes back to the text.
    await user.keyboard("{Control>}{Alt>}k{/Alt}{/Control}");
    const panel = await screen.findByRole("region", { name: "KI-Hilfe" });
    within(panel).getByRole("button", { name: "KI-Hilfe schließen" }).focus();
    await user.keyboard("{Control>}{Alt>}k{/Alt}{/Control}");
    expect(screen.queryByRole("region", { name: "KI-Hilfe" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Text von Notizblock" })).toHaveFocus();
  });

  it("does not put a suggestion where the text has changed since", async () => {
    const user = userEvent.setup();
    const { text } = await openEditor();
    await user.type(text, "Ein langer Satz.");
    select(text, 0, 16);
    await user.click(screen.getByRole("button", { name: /KI-Hilfe/ }));
    const panel = await screen.findByRole("region", { name: "KI-Hilfe" });
    await user.click(within(panel).getByRole("button", { name: "Umformulieren" }));
    await within(panel).findByRole("button", { name: "Ersetzen" });

    fireEvent.change(text, { target: { value: "Ganz anderer Text." } });
    await user.click(within(panel).getByRole("button", { name: "Ersetzen" }));
    expect(await within(panel).findByText(/Der Vorschlag passt nicht mehr/)).toBeInTheDocument();
    expect(text.value).toBe("Ganz anderer Text.");
  });

  it("asks for a new suggestion on the same passage", async () => {
    const user = userEvent.setup();
    const sent = captureWritingRuns();
    const { text } = await openEditor();
    await user.type(text, "Ein Satz.");
    select(text, 0, 9);
    await user.click(screen.getByRole("button", { name: /KI-Hilfe/ }));
    const panel = await screen.findByRole("region", { name: "KI-Hilfe" });
    await user.click(within(panel).getByRole("button", { name: "Umformulieren" }));
    await within(panel).findByText("Neu formuliert: Ein Satz.");
    await user.click(within(panel).getByRole("button", { name: "Neuer Vorschlag" }));
    await within(panel).findByText("Noch einmal anders: Ein Satz.");
    expect(sent[1]?.fields).toMatchObject({
      aktion: "umformulieren",
      bisheriger_vorschlag: "Neu formuliert: Ein Satz.",
    });
  });

  it("shows the platform's refusal, such as missing credits", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.post(`${base}/api/v1/runs/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "insufficient_credits",
            detail: "Dein Guthaben reicht nicht.",
            balance: "0.00",
            credits_exhausted: true,
          },
          { status: 402 },
        ),
      ),
    );
    const { text } = await openEditor();
    await user.type(text, "Ein Satz.");
    select(text, 0, 9);
    await user.click(screen.getByRole("button", { name: /KI-Hilfe/ }));
    const panel = await screen.findByRole("region", { name: "KI-Hilfe" });
    await user.click(within(panel).getByRole("button", { name: "Kürzen" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Dein Guthaben reicht nicht.",
    );
    expect(
      within(panel).queryByRole("button", { name: "Neuer Vorschlag" }),
    ).not.toBeInTheDocument();
  });

  it("opens a file on this PC, saves it back and stops at a change made elsewhere", async () => {
    const user = userEvent.setup();
    const { services } = await openEditor();
    const documents = services.bridge.documents as ReturnType<typeof createFakeDocuments>;

    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Datei auf diesem PC …" }));
    const text = (await screen.findByRole("textbox", {
      name: "Text von Projektskizze.md",
    })) as HTMLTextAreaElement;
    expect(screen.getByText("Datei auf diesem PC")).toBeInTheDocument();

    await user.type(text, "Neu.");
    expect(screen.getByRole("tab", { name: "Projektskizze.md •" })).toBeInTheDocument();
    await user.keyboard("{Control>}s{/Control}");
    await screen.findByText("Gespeichert");
    expect(documents.disk.files.get("Projektskizze.md")).toMatch(/Neu\.$/);

    documents.disk.writeExternally("Projektskizze.md", "Von woanders.");
    await user.type(text, " Mehr.");
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    expect(await screen.findByText(/inzwischen geändert/)).toBeInTheDocument();
    expect(documents.disk.files.get("Projektskizze.md")).toBe("Von woanders.");

    await user.click(screen.getByRole("button", { name: "Trotzdem speichern" }));
    await screen.findByText("Gespeichert");
    expect(documents.disk.files.get("Projektskizze.md")).toMatch(/Neu\. Mehr\.$/);
  });

  it("does nothing on Ctrl+S while there is nothing to save, like the disabled button", async () => {
    const user = userEvent.setup();
    const { services } = await openEditor();
    const documents = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    const save = vi.spyOn(documents, "save");

    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Datei auf diesem PC …" }));
    const text = await screen.findByRole("textbox", { name: "Text von Projektskizze.md" });
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();

    // Changed elsewhere, unchanged here: a save would only report a conflict.
    documents.disk.writeExternally("Projektskizze.md", "Von woanders.");
    await user.click(text);
    await user.keyboard("{Control>}s{/Control}");
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByText(/inzwischen geändert/)).not.toBeInTheDocument();
    expect(documents.disk.files.get("Projektskizze.md")).toBe("Von woanders.");
  });

  it("says when a file on this PC is not text", async () => {
    const user = userEvent.setup();
    const { services } = await openEditor();
    const documents = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    documents.disk.files.set("Projektskizze.md", null);
    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Datei auf diesem PC …" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("keine Textdatei");
  });

  it("saves the Notizblock as a file on this PC and clears the pad", async () => {
    const user = userEvent.setup();
    const { text, services } = await openEditor();
    const documents = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    await user.type(text, "Mein Entwurf");
    await user.click(screen.getByRole("button", { name: "Speichern unter" }));
    await user.click(await screen.findByRole("menuitem", { name: "Auf diesem PC …" }));
    expect(await screen.findByRole("tab", { name: "Notizen.md" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(documents.disk.files.get("Notizen.md")).toBe("Mein Entwurf");
    await user.click(screen.getByRole("tab", { name: "Notizblock" }));
    expect(screen.getByRole("textbox", { name: "Text von Notizblock" })).toHaveValue("");
  });

  it("edits a file in a folder on the platform and reloads after a conflict", async () => {
    const user = userEvent.setup();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Aus einem Ordner auf der Plattform …" }),
    );
    // Fluent's focus trap (tabster) can mark the open dialog aria-hidden under jsdom
    // when the machine is busy (see telemetry.test.tsx), so these queries include hidden elements.
    const dialog = await screen.findByRole("dialog", { hidden: true });
    await user.click(
      await within(dialog).findByRole("button", { name: /Seminar Medienbildung/, hidden: true }),
    );
    // Only text files open.
    expect(
      await within(dialog).findByRole("button", { name: "Tafel.png", hidden: true }),
    ).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Ablaufplan.md", hidden: true }));

    const text = (await screen.findByRole("textbox", {
      name: "Text von Ablaufplan.md",
    })) as HTMLTextAreaElement;
    expect(
      screen.getByText("Ordner „Seminar Medienbildung“ auf der Plattform · Ablaufplan.md"),
    ).toBeInTheDocument();
    await user.type(text, "Ergänzung.");
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await screen.findByText("Gespeichert");

    mockServer.use(
      http.put(`${base}/api/v1/folders/:folderId/files/`, () =>
        HttpResponse.json(
          { success: false, error: "file_changed", detail: "Die Datei wurde inzwischen geändert." },
          { status: 409 },
        ),
      ),
    );
    await user.type(text, " Noch mehr.");
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await user.click(await screen.findByRole("button", { name: "Neu laden" }));
    await waitFor(() => expect(text.value).toMatch(/Ergänzung\.$/));
    expect(screen.getByText("Gespeichert")).toBeInTheDocument();
  });

  it("opens a read-only folder file without the AI help", async () => {
    const user = userEvent.setup();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Aus einem Ordner auf der Plattform …" }),
    );
    const dialog = await screen.findByRole("dialog", { hidden: true });
    await user.click(
      await within(dialog).findByRole("button", { name: /Team-Handbuch/, hidden: true }),
    );
    await user.click(
      await within(dialog).findByRole("button", { name: "Willkommen.md", hidden: true }),
    );
    const text = await screen.findByRole("textbox", { name: "Text von Willkommen.md" });
    expect(text).toHaveAttribute("readonly");
    expect(screen.getByText("Nur lesen")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /KI-Hilfe/ })).not.toBeInTheDocument();
  });

  it("asks before closing a document with unsaved changes", async () => {
    const user = userEvent.setup();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Datei auf diesem PC …" }));
    const text = await screen.findByRole("textbox", { name: "Text von Projektskizze.md" });
    await user.type(text, "x");
    await user.click(screen.getByRole("button", { name: "Schließen" }));
    await user.click(await screen.findByRole("button", { name: "Ohne Speichern schließen" }));
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: /Projektskizze/ })).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole("tab", { name: "Notizblock" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});
