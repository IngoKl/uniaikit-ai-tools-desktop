import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { holdRunEvents, mockServer, renderApp } from "@/test/renderApp";
import { activityLine, lineDiff } from "./localFolders";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const folderBar = () => screen.findByRole("region", { name: "Ordner auf diesem PC" });
const messageBox = () => screen.findByRole("textbox", { name: "Nachricht an KI-Chat" });

/** Gives the open chat the browser's sample folder „Scans“, to read and to change. */
async function addScans(user: UserEvent): Promise<HTMLElement> {
  const bar = await folderBar();
  await user.click(within(bar).getByRole("button", { name: "Ordner hinzufügen" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Neuer Ordner – lesen und ändern …" }),
  );
  await within(bar).findByText("Scans");
  return bar;
}

/** Has the chat sort the sample folder, up to the card that asks before it moves the files. */
async function askToSort(user: UserEvent): Promise<HTMLElement> {
  await addScans(user);
  await user.type(await messageBox(), "Sortiere die Scans.{Enter}");
  return screen.findByRole("region", { name: "Der Chat fragt nach" });
}

/** The platform refuses the next decision on a card. */
function refuseDecision(error: string, detail: string) {
  mockServer.use(
    http.post(
      `${MOCK_PLATFORM_URL}/api/v1/runs/:runId/approvals/`,
      () => HttpResponse.json({ success: false, error, detail }, { status: 409 }),
      { once: true },
    ),
  );
}

/** The test sends the events of every run itself, framed as the platform does. */
function scriptRunEvents(): (type: string, data: Record<string, unknown>) => void {
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let id = 0;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      stream = controller;
    },
  });
  mockServer.use(
    http.get(
      `${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`,
      () => new HttpResponse(body, { headers: { "Content-Type": "text/event-stream" } }),
    ),
  );
  return (type, data) => {
    id += 1;
    const frame = `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    stream?.enqueue(encoder.encode(frame));
  };
}

/** What the app answers to the folder calls of a run, in order. */
function recordToolAnswers(): Record<string, FormDataEntryValue | null>[] {
  const answers: Record<string, FormDataEntryValue | null>[] = [];
  mockServer.use(
    http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/tool-results/`, async ({ request }) => {
      const form = await request.formData();
      answers.push({
        call_id: form.get("call_id"),
        outcome: form.get("outcome"),
        error_code: form.get("error_code"),
      });
      return HttpResponse.json({ success: true });
    }),
  );
  return answers;
}

describe("KI-Chat on local folders", () => {
  it("tells the person once when their saved folders had to be reset", async () => {
    const user = userEvent.setup();
    const { services, router } = await renderApp({ path: "/" });
    vi.spyOn(services.bridge.folders, "grantsWereReset").mockResolvedValueOnce(true);

    await router.navigate({ to: "/ki-chat" });

    expect(await screen.findByText(/mussten zurückgesetzt werden/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Verstanden" }));
    expect(screen.queryByText(/mussten zurückgesetzt werden/)).not.toBeInTheDocument();
  });

  it("lists and reads a folder, asks before moving files, then moves them and writes the overview", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/ki-chat" });

    const bar = await screen.findByRole("region", { name: "Ordner auf diesem PC" });
    await user.click(within(bar).getByRole("button", { name: "Ordner hinzufügen" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Neuer Ordner – lesen und ändern …" }),
    );
    expect(await within(bar).findByText("Scans")).toBeVisible();
    expect(within(bar).getByRole("radio", { name: "Nachfragen" })).toBeChecked();

    const box = screen.getByRole("textbox", { name: "Nachricht an KI-Chat" });
    await user.type(box, "Sortiere die Scans.{Enter}");

    const card = await screen.findByRole("region", { name: "Der Chat fragt nach" });
    expect(card).toHaveTextContent("Der Chat möchte 3 Dateien verschieben.");
    expect(card).toHaveTextContent("Scan_001.pdf → Rechnungen/2026-03 Stadtwerke.pdf");
    expect(screen.getByText("Sieht sich „Scans“ an")).toBeVisible();
    expect(screen.getByText("Liest „Scan_001.pdf“")).toBeVisible();

    await user.click(within(card).getByRole("button", { name: "Ausführen" }));

    expect(await screen.findByText("Verschiebt 3 Dateien")).toBeVisible();
    expect(await screen.findByText("Speichert „Übersicht.docx“")).toBeVisible();
    const [grant] = await services.bridge.folders.list();
    const tree = services.bridge.folders;
    await waitFor(async () =>
      expect(await tree.readText(grant?.grant ?? "", "Scan_001.pdf")).toBeNull(),
    );
    // Files the moves did not touch stay where they were.
    expect(await tree.readText(grant?.grant ?? "", "Notizen/Ideen.txt")).toContain("Quiz");
    expect(screen.queryByRole("region", { name: "Der Chat fragt nach" })).not.toBeInTheDocument();

    // Then it offers to put the duplicate in the Recycle Bin, on a card that looks like a warning.
    const deleting = await screen.findByRole("region", { name: "Der Chat möchte Dateien löschen" });
    expect(
      within(deleting).getByRole("list", { name: "Diese Dateien und Ordner" }),
    ).toHaveTextContent("Scan_001 (Kopie).pdf");
    expect(deleting).toHaveTextContent("du kannst sie dort wiederherstellen.");
    await user.click(within(deleting).getByRole("button", { name: "In den Papierkorb" }));

    expect(await screen.findByText("Verschiebt 1 Datei in den Papierkorb")).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: /Der Chat/ })).not.toBeInTheDocument(),
    );
  });

  it("runs without a card in the automatic mode", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/ki-chat" });

    const bar = await screen.findByRole("region", { name: "Ordner auf diesem PC" });
    await user.click(within(bar).getByRole("button", { name: "Ordner hinzufügen" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Neuer Ordner – lesen und ändern …" }),
    );
    await user.click(await within(bar).findByRole("radio", { name: "Automatisch" }));
    expect(within(bar).getByText(/ohne nachzufragen/)).toBeVisible();

    await user.type(
      screen.getByRole("textbox", { name: "Nachricht an KI-Chat" }),
      "Sortiere die Scans.{Enter}",
    );

    expect(await screen.findByText("Speichert „Übersicht.docx“")).toBeVisible();
    expect(await screen.findByText("Verschiebt 1 Datei in den Papierkorb")).toBeVisible();
    expect(screen.queryByRole("region", { name: /Der Chat/ })).not.toBeInTheDocument();
  });

  it("takes a folder's grant back, in every chat that uses it", async () => {
    const user = userEvent.setup();
    const { router, services } = await renderApp({ path: "/ki-chat" });
    await router.navigate({ to: "/ki-chat", search: { c: "conv-ki-1" } });
    await addScans(user);
    await router.navigate({ to: "/ki-chat", search: {} });
    await waitFor(async () =>
      expect(within(await folderBar()).queryByText("Scans")).not.toBeInTheDocument(),
    );
    const bar = await folderBar();
    const add = within(bar).getByRole("button", { name: "Ordner hinzufügen" });
    await user.click(add);
    await user.click(await screen.findByRole("menuitem", { name: "„Scans“ verwenden" }));
    expect(await within(bar).findByText("Scans")).toBeVisible();

    await user.click(add);
    await user.click(await screen.findByRole("menuitem", { name: /„Scans“ nicht mehr freigeben/ }));

    await waitFor(() => expect(within(bar).queryByText("Scans")).not.toBeInTheDocument());
    expect(await services.bridge.folders.list()).toEqual([]);
    // The other chat lost it too, and it is no longer offered.
    await router.navigate({ to: "/ki-chat", search: { c: "conv-ki-1" } });
    await screen.findAllByRole("article");
    expect(within(await folderBar()).queryByText("Scans")).not.toBeInTheDocument();
    await user.click(within(await folderBar()).getByRole("button", { name: "Ordner hinzufügen" }));
    await screen.findByRole("menuitem", { name: /Neuer Ordner – nur lesen/ });
    expect(screen.queryByRole("menuitem", { name: /Scans/ })).not.toBeInTheDocument();
  });

  it("keeps the folder and says so when the grant cannot be taken back", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/ki-chat" });
    const bar = await addScans(user);
    vi.spyOn(services.bridge.folders, "remove").mockRejectedValueOnce({
      code: "io_error",
      message: "io_error",
    });
    await user.click(within(bar).getByRole("button", { name: "Ordner hinzufügen" }));
    await user.click(await screen.findByRole("menuitem", { name: /„Scans“ nicht mehr freigeben/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/konnte nicht entzogen werden/);
    expect(within(bar).getByText("Scans")).toBeVisible();
  });

  it("starts a new chat empty: no exchange, no draft, no folders", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/ki-chat" });
    const bar = await addScans(user);
    await user.click(within(bar).getByRole("radio", { name: "Automatisch" }));
    await user.type(await messageBox(), "Sortiere die Scans.{Enter}");
    await screen.findByText("Verschiebt 1 Datei in den Papierkorb");
    await user.type(await messageBox(), "Und jetzt die Fotos");

    await user.click(screen.getByRole("button", { name: "Neuer KI-Chat" }));

    expect(await screen.findByText(/um den Chat zu beginnen/)).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(await messageBox()).toHaveValue("");
    expect(within(await folderBar()).queryByText("Scans")).not.toBeInTheDocument();
    // The next folder starts with asking again.
    expect(within(await addScans(user)).getByRole("radio", { name: "Nachfragen" })).toBeChecked();
  });

  it("announces the card, and gives the focus to the message box when it goes", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/ki-chat" });
    const card = await askToSort(user);

    const said = await screen.findByText(
      "Der Chat fragt nach: Der Chat möchte 3 Dateien verschieben.",
    );
    expect(said).toHaveAttribute("role", "status");

    await user.click(within(card).getByRole("button", { name: "Ausführen" }));
    const next = await screen.findByRole("region", { name: "Der Chat möchte Dateien löschen" });
    expect(await messageBox()).toHaveFocus();
    expect(
      await screen.findByText(
        "Der Chat fragt nach: Der Chat möchte eine doppelte Datei in den Papierkorb legen.",
      ),
    ).toHaveAttribute("role", "status");

    await user.click(within(next).getByRole("button", { name: "Ablehnen" }));
    await waitFor(() => expect(next).not.toBeInTheDocument());
    expect(await messageBox()).toHaveFocus();
    expect(screen.queryByText(/^Der Chat fragt nach: /)).not.toBeInTheDocument();
  });

  it("leaves what the person is writing alone when they confirm a card", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/ki-chat" });
    const card = await askToSort(user);
    await user.type(await messageBox(), "Danach bitte noch eine Übersicht");

    await user.click(within(card).getByRole("button", { name: "Ausführen" }));

    expect(await screen.findByText("Verschiebt 3 Dateien")).toBeVisible();
    expect(await messageBox()).toHaveValue("Danach bitte noch eine Übersicht");
  });

  it("keeps the card when the platform refuses the decision, to press it again", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/ki-chat" });
    await askToSort(user);
    refuseDecision("turn_in_progress", "In diesem Chat läuft noch eine Antwort.");
    const card = () => screen.findByRole("region", { name: "Der Chat fragt nach" });

    await user.click(within(await card()).getByRole("button", { name: "Ausführen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "In diesem Chat läuft noch eine Antwort.",
    );
    const again = within(await card()).getByRole("button", { name: "Ausführen" });
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    expect(await screen.findByText("Verschiebt 3 Dateien")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Der Chat fragt nach" })).not.toBeInTheDocument();
  });

  it.each(["Ausführen", "Ablehnen"])(
    "takes a card away that was decided somewhere else („%s“)",
    async (button) => {
      const user = userEvent.setup();
      await renderApp({ path: "/ki-chat" });
      const card = await askToSort(user);
      refuseDecision("proposal_not_pending", "Über diesen Vorschlag ist schon entschieden.");

      await user.click(within(card).getByRole("button", { name: button }));

      await waitFor(() =>
        expect(screen.queryByRole("region", { name: /^Der Chat/ })).not.toBeInTheDocument(),
      );
      expect(await messageBox()).toHaveFocus();
    },
  );

  it.each([
    ["another view", { to: "/" }],
    ["another chat", { to: "/ki-chat", search: { c: "conv-ki-1" } }],
  ] as const)("goes on with the folder when the person opens %s", async (_, elsewhere) => {
    const user = userEvent.setup();
    const release = holdRunEvents();
    const { router, services } = await renderApp({ path: "/ki-chat" });
    const execute = vi.spyOn(services.bridge.folders, "execute");
    await addScans(user);
    await user.type(await messageBox(), "Sortiere die Scans.{Enter}");
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ c: expect.any(String) }),
    );
    const { c } = router.state.location.search as { c: string };
    const question = screen.getByRole("article", { name: "Deine Nachricht" });

    await router.navigate(elsewhere);
    await waitFor(() => expect(question).not.toBeInTheDocument());
    release();
    await waitFor(() =>
      expect(execute.mock.calls.map(([call]) => call.tool)).toEqual(["list_files", "read_file"]),
    );

    // Back in the chat, it asks, and still has the folder for the yes.
    await router.navigate({ to: "/ki-chat", search: { c } });
    const card = await screen.findByRole("region", { name: "Der Chat fragt nach" });
    expect(within(await folderBar()).getByText("Scans")).toBeVisible();
    await user.click(within(card).getByRole("button", { name: "Ausführen" }));
    expect(await screen.findByText("Verschiebt 3 Dateien")).toBeVisible();
  });

  it("sends the first message of a chat also when the person leaves at once, and lets them go", async () => {
    const user = userEvent.setup();
    let create = () => {};
    const created = new Promise<void>((resolve) => {
      create = resolve;
    });
    mockServer.use(http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/`, () => created));
    const { router, services } = await renderApp({ path: "/ki-chat" });
    const execute = vi.spyOn(services.bridge.folders, "execute");
    await addScans(user);
    await user.type(await messageBox(), "Räum die Scans auf.{Enter}");

    await router.navigate({ to: "/" });
    create();

    await waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(router.state.location.pathname).toBe("/");
    await router.navigate({ to: "/ki-chat" });
    await user.click(await screen.findByRole("link", { name: /Räum die Scans auf/ }));
    expect(await screen.findByRole("region", { name: "Der Chat fragt nach" })).toBeVisible();
    expect(within(await folderBar()).getByText("Scans")).toBeVisible();
  });

  it.each([["the chat"], ["another view"]])(
    "stops following a folder turn when the person signs out from %s",
    async (place) => {
      const user = userEvent.setup();
      const reading = vi.fn();
      const stopped = vi.fn();
      mockServer.use(
        http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`, ({ request }) => {
          reading();
          request.signal.addEventListener("abort", stopped);
          return new Promise<Response>(() => {});
        }),
      );
      const { router } = await renderApp({ path: "/ki-chat" });
      await addScans(user);
      await user.type(await messageBox(), "Sortiere die Scans.{Enter}");
      await waitFor(() => expect(reading).toHaveBeenCalled());
      if (place === "another view") {
        const question = screen.getByRole("article", { name: "Deine Nachricht" });
        await router.navigate({ to: "/" });
        await waitFor(() => expect(question).not.toBeInTheDocument());
      }
      expect(stopped).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: /Ingo/ }));
      await user.click(await screen.findByRole("menuitem", { name: "Abmelden" }));

      await waitFor(() => expect(stopped).toHaveBeenCalled());
    },
  );

  it("runs a call only on a folder the chat was given; another granted one is refused", async () => {
    const user = userEvent.setup();
    const answers = recordToolAnswers();
    const emit = scriptRunEvents();
    const { services } = await renderApp({ path: "/ki-chat" });
    const { folders } = services.bridge;
    // Granted on this PC for another chat.
    const other = await folders.add(true);
    await addScans(user);
    const given = (await folders.list()).find((folder) => folder.grant !== other?.grant);
    const execute = vi.spyOn(folders, "execute");
    const read = (callId: string, grant: string | undefined) =>
      emit("tool_request", {
        call_id: callId,
        tool: "read_file",
        grant,
        args: { path: "Notizen/Ideen.txt" },
        timeout_seconds: 10,
      });

    await user.type(await messageBox(), "Hallo{Enter}");
    read("call-1", other?.grant);
    read("call-2", given?.grant);

    await waitFor(() => expect(answers).toHaveLength(2));
    expect(answers).toEqual(
      expect.arrayContaining([
        { call_id: "call-1", outcome: "error", error_code: "grant_missing" },
        { call_id: "call-2", outcome: "ok", error_code: null },
      ]),
    );
    expect(execute.mock.calls.map(([request]) => request.callId)).toEqual(["call-2"]);
  });

  it("words a delete the person did not confirm", async () => {
    const { t } = await createI18n("de");
    const line = activityLine(
      t,
      {
        type: "tool_request",
        call_id: "c1",
        tool: "delete_files",
        grant: "g1",
        args: { paths: ["a.txt"] },
        timeout_seconds: 60,
      },
      { ok: false, code: "not_confirmed" },
      "Scans",
    );
    expect(line).toBe("„Scans“: du hast es nicht bestätigt; nichts wurde geändert");
  });

  it("diffs lines", () => {
    expect(lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
  });
});
