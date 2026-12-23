import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

type User = ReturnType<typeof userEvent.setup>;

function fieldOf(title: string) {
  return screen.findByRole<HTMLTextAreaElement>("textbox", { name: `Text von ${title}` });
}

async function openFromPc(user: User) {
  await user.click(await screen.findByRole("button", { name: "Öffnen" }));
  await user.click(await screen.findByRole("menuitem", { name: "Datei auf diesem PC …" }));
}

/** The open documents as their tabs name them; the one in front in brackets. */
function openTabs() {
  const tabs = within(screen.getByRole("tablist", { name: "Offene Dokumente" }));
  return tabs.getAllByRole("tab").map((tab) => {
    // Fluent holds the space of the bold label with a hidden copy behind it.
    const label = tab.firstElementChild?.textContent;
    return tab.getAttribute("aria-selected") === "true" ? `[${label}]` : label;
  });
}

/** The folder dialog, in „Seminar Medienbildung“; hidden elements as in the tests below. */
async function seminarDialog(user: User, button: string, item: string) {
  await user.click(await screen.findByRole("button", { name: button }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
  const dialog = within(await screen.findByRole("dialog", { hidden: true }));
  await user.click(
    await dialog.findByRole("button", { name: /Seminar Medienbildung/, hidden: true }),
  );
  return dialog;
}

async function openFromFolder(user: User, file: string) {
  const dialog = await seminarDialog(user, "Öffnen", "Aus einem Ordner auf der Plattform …");
  await user.click(await dialog.findByRole("button", { name: file, hidden: true }));
  return fieldOf(file);
}

/** Starts „Speichern unter“ into the folder and hands back the dialog, still open. */
async function saveToFolder(user: User, name: string) {
  const dialog = await seminarDialog(
    user,
    "Speichern unter",
    "In einem Ordner auf der Plattform …",
  );
  const field = await dialog.findByRole("textbox", { name: "Dateiname", hidden: true });
  await user.clear(field);
  await user.type(field, name);
  await user.click(dialog.getByRole("button", { name: "Speichern", hidden: true }));
  return dialog;
}

const FOLDER_FILE = "/api/v1/folders/:folderId/files/";
const RUN_EVENTS = "/api/v1/runs/:runId/events/";

/**
 * Holds back the platform's answer to the next such request; the function
 * returned lets it go and waits until the app has read it.
 */
function hold(method: "get" | "put", path: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockServer.use(
    http[method](
      `${base}${path}`,
      async () => {
        await released;
        return undefined;
      },
      { once: true },
    ),
  );
  return () =>
    act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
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

  it("keeps a suggestion while another document or the preview is in front", async () => {
    const user = userEvent.setup();
    const sent = captureWritingRuns();
    const { text } = await openEditor();
    await openFromPc(user);
    await fieldOf("Projektskizze.md");
    const [pad, file] = screen.getAllByRole("tab", { name: /Notizblock|Projektskizze/ });
    if (!pad || !file) throw new Error("both documents have a tab");
    await user.click(pad);
    fireEvent.change(text, { target: { value: "Ein Satz." } });
    select(text, 0, 9);
    await user.click(screen.getByRole("button", { name: /KI-Hilfe/ }));
    const help = () => within(screen.getByRole("region", { name: "KI-Hilfe" }));
    const write = hold("get", RUN_EVENTS);
    await user.click(help().getByRole("button", { name: "Umformulieren" }));

    // It is still being written when the other document comes to front.
    await user.click(file);
    expect(help().queryByRole("region", { name: "Vorschlag" })).not.toBeInTheDocument();
    expect(file).toHaveFocus();
    await write();
    await user.click(pad);
    expect(help().getByText("Neu formuliert: Ein Satz.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Vorschau" }));
    expect(screen.queryByRole("region", { name: "KI-Hilfe" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Vorschau" }));

    await user.click(help().getByRole("button", { name: "Ersetzen" }));
    expect((await fieldOf("Notizblock")).value).toBe("Neu formuliert: Ein Satz.");
    expect(sent).toHaveLength(1);
  });

  it("keeps a finished suggestion when the help is closed and stops one being written", async () => {
    const user = userEvent.setup();
    const canceled = vi.fn();
    mockServer.use(http.post(`${base}/api/v1/runs/:runId/cancel/`, canceled));
    const { text } = await openEditor();
    fireEvent.change(text, { target: { value: "Ein Satz." } });
    select(text, 0, 9);
    const toggle = await screen.findByRole("button", { name: /KI-Hilfe/ });
    const help = () => within(screen.getByRole("region", { name: "KI-Hilfe" }));
    await user.click(toggle);
    await user.click(help().getByRole("button", { name: "Umformulieren" }));
    await help().findByText("Neu formuliert: Ein Satz.");
    await user.click(help().getByRole("button", { name: "KI-Hilfe schließen" }));
    await user.click(toggle);
    expect(help().getByText("Neu formuliert: Ein Satz.")).toBeInTheDocument();
    expect(canceled).not.toHaveBeenCalled();

    const write = hold("get", RUN_EVENTS);
    await user.click(help().getByRole("button", { name: "Neuer Vorschlag" }));
    expect(help().getByText("Wird geschrieben …")).toBeInTheDocument();
    await user.click(help().getByRole("button", { name: "KI-Hilfe schließen" }));
    await waitFor(() => expect(canceled).toHaveBeenCalledOnce());
    await write();
    await user.click(toggle);
    expect(help().queryByRole("region", { name: "Vorschlag" })).not.toBeInTheDocument();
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

describe("the open documents", () => {
  it("keep a copy and the file it was made from apart", async () => {
    const user = userEvent.setup();
    await openEditor();
    await openFromFolder(user, "Ablaufplan.md");
    await saveToFolder(user, "Kopie.md");
    await fieldOf("Kopie.md");
    const original = await openFromFolder(user, "Ablaufplan.md");
    expect(openTabs()).toEqual(["Notizblock", "Kopie.md", "[Ablaufplan.md]"]);

    await user.type(original, "Nur im Original.");
    expect(openTabs()).toEqual(["Notizblock", "Kopie.md", "[Ablaufplan.md •]"]);
    await user.click(screen.getByRole("tab", { name: "Kopie.md" }));
    expect((await fieldOf("Kopie.md")).value).not.toMatch(/Nur im Original/);
    await user.click(screen.getByRole("button", { name: "Schließen" }));
    expect(openTabs()).toEqual(["[Notizblock]", "Ablaufplan.md •"]);
  });

  it("show a file on this PC once, with its unsaved changes", async () => {
    const user = userEvent.setup();
    const { services } = await openEditor();
    const { disk } = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    await openFromPc(user);
    await user.type(await fieldOf("Projektskizze.md"), "Meins.");
    await user.click(screen.getByRole("tab", { name: "Notizblock" }));
    disk.writeExternally("Projektskizze.md", "Von woanders.");

    await openFromPc(user);
    expect((await fieldOf("Projektskizze.md")).value).toMatch(/Meins\.$/);
    expect(openTabs()).toEqual(["Notizblock", "[Projektskizze.md •]"]);
    // It still knows which state it read, so the save finds the other change.
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    expect(await screen.findByText(/inzwischen geändert/)).toBeInTheDocument();
    expect(disk.files.get("Projektskizze.md")).toBe("Von woanders.");
  });

  it("show a file opened again as it is on disk while nothing was changed here", async () => {
    const user = userEvent.setup();
    const { services } = await openEditor();
    const { disk } = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    await openFromPc(user);
    const text = await fieldOf("Projektskizze.md");
    disk.writeExternally("Projektskizze.md", "Von woanders.");
    await openFromPc(user);
    await waitFor(() => expect(text).toHaveValue("Von woanders."));
    expect(openTabs()).toEqual(["Notizblock", "[Projektskizze.md]"]);

    await user.type(text, " Und von hier.");
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await screen.findByText("Gespeichert");
    expect(disk.files.get("Projektskizze.md")).toBe("Von woanders. Und von hier.");
  });

  it("refuse a new file over one that is open in another tab", async () => {
    const user = userEvent.setup();
    const { text, services } = await openEditor();
    const { disk } = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    // The name the save dialog suggests for the pad.
    disk.files.clear();
    disk.files.set("Notizen.md", "Schon da.");
    await openFromPc(user);
    await fieldOf("Notizen.md");
    await user.click(screen.getByRole("tab", { name: "Notizblock" }));
    await user.type(text, "Mein Entwurf");
    await user.keyboard("{Control>}s{/Control}");
    expect(await screen.findByRole("alert")).toHaveTextContent("in einem anderen Tab geöffnet");
    expect(disk.files.get("Notizen.md")).toBe("Schon da.");
    expect(text).toHaveValue("Mein Entwurf");

    await user.click(screen.getByRole("tab", { name: "Notizen.md" }));
    await user.click(screen.getByRole("button", { name: "Schließen" }));
    await user.click(text);
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(disk.files.get("Notizen.md")).toBe("Mein Entwurf"));
    expect(openTabs()).toEqual(["Notizblock", "[Notizen.md]"]);
  });

  it("refuse a folder file that is open in another tab", async () => {
    const user = userEvent.setup();
    const { text } = await openEditor();
    await openFromFolder(user, "Ablaufplan.md");
    await user.click(screen.getByRole("tab", { name: "Notizblock" }));
    await user.type(text, "Mein Entwurf");
    const saved = vi.fn();
    mockServer.use(http.put(`${base}/api/v1/folders/:folderId/files/`, saved));
    const dialog = await saveToFolder(user, "Ablaufplan.md");
    expect(await dialog.findByRole("alert", { hidden: true })).toHaveTextContent(
      "in einem anderen Tab geöffnet",
    );
    expect(saved).not.toHaveBeenCalled();
  });
});

describe("a folder dialog closed before the platform answered", () => {
  it("does not open its file under somebody who types on", async () => {
    const user = userEvent.setup();
    const { text } = await openEditor();
    await user.type(text, "alt");
    const answer = hold("get", FOLDER_FILE);
    const dialog = await seminarDialog(user, "Öffnen", "Aus einem Ordner auf der Plattform …");
    await user.click(await dialog.findByRole("button", { name: "Ablaufplan.md", hidden: true }));
    await user.click(dialog.getByRole("button", { name: "Abbrechen", hidden: true }));
    await user.type(await fieldOf("Notizblock"), " und neu");

    await answer();
    expect(await fieldOf("Notizblock")).toHaveValue("alt und neu");
    expect(screen.queryByRole("tab", { name: "Ablaufplan.md" })).not.toBeInTheDocument();
  });

  it("leaves a dialog opened after it alone", async () => {
    const user = userEvent.setup();
    const { text } = await openEditor();
    await user.type(text, "alt");
    const answer = hold("put", FOLDER_FILE);
    const saving = await saveToFolder(user, "Danach.md");
    await user.click(saving.getByRole("button", { name: "Abbrechen", hidden: true }));
    await seminarDialog(user, "Öffnen", "Aus einem Ordner auf der Plattform …");

    await answer();
    const dialog = within(screen.getByRole("dialog", { hidden: true }));
    expect(dialog.getByRole("button", { name: "Ablaufplan.md", hidden: true })).toBeInTheDocument();
  });
});

describe("typing while a save is still running", () => {
  it("stays in the Notizblock when it was saved into a folder", async () => {
    const user = userEvent.setup();
    const { text } = await openEditor();
    await user.type(text, "alt");
    const answer = hold("put", FOLDER_FILE);
    const dialog = await saveToFolder(user, "Langsam.md");
    await user.click(dialog.getByRole("button", { name: "Abbrechen", hidden: true }));
    await user.type(await fieldOf("Notizblock"), " und neu");

    await answer();
    // The file is there, but the pad stays in front: somebody is typing in it.
    const file = await screen.findByRole("tab", { name: "Langsam.md" });
    expect(await fieldOf("Notizblock")).toHaveValue("alt und neu");
    await user.click(file);
    expect(await fieldOf("Langsam.md")).toHaveValue("alt");
    expect(screen.getByText("Gespeichert")).toBeInTheDocument();
  });

  it("stays in the Notizblock when it was saved on this PC", async () => {
    const user = userEvent.setup();
    const { text, services } = await openEditor();
    const documents = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    const write = documents.saveAs;
    let answer = () => {};
    vi.spyOn(documents, "saveAs").mockImplementation(async (...args) => {
      const saved = await write(...args);
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return saved;
    });
    await user.type(text, "alt");
    await user.keyboard("{Control>}s{/Control}");
    await user.type(text, " und neu");

    answer();
    await screen.findByRole("tab", { name: "Notizen.md" });
    expect(await fieldOf("Notizblock")).toHaveValue("alt und neu");
    expect(documents.disk.files.get("Notizen.md")).toBe("alt");
  });

  it("stays in a file that was saved under a new name", async () => {
    const user = userEvent.setup();
    await openEditor();
    await user.type(await openFromFolder(user, "Aufgabe 1.md"), "alt");
    const answer = hold("put", FOLDER_FILE);
    const dialog = await saveToFolder(user, "Aufgabe 2.md");
    await user.click(dialog.getByRole("button", { name: "Abbrechen", hidden: true }));
    await user.type(await fieldOf("Aufgabe 1.md"), " und neu");

    await answer();
    expect(await screen.findByRole("tab", { name: "Aufgabe 2.md •" })).toBeInTheDocument();
    expect((await fieldOf("Aufgabe 2.md")).value).toMatch(/alt und neu$/);
  });

  it("goes to the new file, also when the save of the old one answers last", async () => {
    const user = userEvent.setup();
    const { services } = await openEditor();
    const documents = services.bridge.documents as ReturnType<typeof createFakeDocuments>;
    await user.type(await openFromFolder(user, "Aufgabe 1.md"), "Nur hier.");
    const answer = hold("put", FOLDER_FILE);
    await user.keyboard("{Control>}s{/Control}");
    await user.click(screen.getByRole("button", { name: "Speichern unter" }));
    await user.click(await screen.findByRole("menuitem", { name: "Auf diesem PC …" }));
    await screen.findByText("Datei auf diesem PC");

    await answer();
    expect(screen.getByText("Datei auf diesem PC")).toBeInTheDocument();
    await user.type(await fieldOf("Aufgabe 1.md"), " Mehr.");
    await user.keyboard("{Control>}s{/Control}");
    await screen.findByText("Gespeichert");
    expect(documents.disk.files.get("Aufgabe 1.md")).toMatch(/Nur hier\. Mehr\.$/);
  });

  it("is not replaced by a reload asked for before", async () => {
    const user = userEvent.setup();
    await openEditor();
    const text = await openFromFolder(user, "Aufgabe 1.md");
    mockServer.use(
      http.put(
        `${base}/api/v1/folders/:folderId/files/`,
        () =>
          HttpResponse.json(
            { success: false, error: "file_changed", detail: "Die Datei wurde geändert." },
            { status: 409 },
          ),
        { once: true },
      ),
    );
    await user.type(text, "Meins.");
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    const answer = hold("get", FOLDER_FILE);
    await user.click(await screen.findByRole("button", { name: "Neu laden" }));
    await user.type(text, " Mehr.");

    await answer();
    expect(text.value).toMatch(/Meins\. Mehr\.$/);
    // Asked again, the file comes and the changes go, as the button says.
    await user.click(screen.getByRole("button", { name: "Neu laden" }));
    await waitFor(() => expect(text.value).not.toMatch(/Meins/));
  });
});
