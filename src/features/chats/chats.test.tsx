import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Chatbot, Message } from "@/api/types";
import { chatbots, clientConfig, sampleRun, storedConversations } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { contrastStyle } from "@/test/contrastStyle";
import { mockServer, renderApp } from "@/test/renderApp";
import { attachmentProblems, groupChatbots, isBeingWritten, withoutTurn } from "./chats";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

// The mock keeps conversations between the tests of this file; tests do not rely on order.

// A file the app can append to a FormData: jsdom's FormData takes only jsdom's
// Blob, and the global File is Node's (src/test/setup.ts), so the name is set on a Blob.
const named = (name: string, content: string): File =>
  Object.assign(new Blob([content]), { name }) as unknown as File;

/** A file that the drop handler reads like any other; its size is set without allocating it. */
function made(name: string, size = 10): File {
  const file = new File(["x"], name, { lastModified: 1 });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

/** How long a debounced search may take to show its result. */
const SEARCH_WAIT_MS = 5000;

const answers = () => screen.getAllByRole("article", { name: /^Antwort von / });
const questions = () => screen.getAllByRole("article", { name: "Deine Nachricht" });

const AI_NOTICE =
  "Du chattest mit einer KI. Die Antworten werden automatisch erzeugt und können Fehler enthalten.";

describe("Chats", () => {
  it("lists KI-Chat conversations under KI-Chat only, and moves one opened under Chats", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/chats" });

    const chats = await screen.findByRole("navigation", { name: "Deine Chats" });
    expect(within(chats).getByRole("link", { name: /Fragen zu Sitzung 4/ })).toBeVisible();
    expect(
      within(chats).queryByRole("link", { name: /Literaturliste ordnen/ }),
    ).not.toBeInTheDocument();
    // The picker offers the specialized chatbots; the KI-Chat has its own entry.
    expect(screen.queryByRole("link", { name: /^KI-Chat/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "KI-Chat" }));
    const kiChats = await screen.findByRole("navigation", { name: "Deine KI-Chats" });
    expect(within(kiChats).getAllByRole("link")).toHaveLength(1);
    expect(within(kiChats).getByRole("link", { name: /Literaturliste ordnen/ })).toBeVisible();
    expect(await screen.findByRole("textbox", { name: "Nachricht an KI-Chat" })).toBeVisible();

    // An old address of a KI-Chat conversation under Chats opens it in the KI-Chat view.
    await router.navigate({ to: "/chats", search: { c: "conv-ki-1" } });
    await waitFor(() => expect(router.state.location.pathname).toBe("/ki-chat"));
    expect(router.state.location.search).toMatchObject({ c: "conv-ki-1" });
  });

  it("lists the person's conversations and opens one", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/chats" });

    const list = await screen.findByRole("navigation", { name: "Deine Chats" });
    await user.click(within(list).getByRole("link", { name: /Fragen zu Sitzung 4/ }));

    expect(await screen.findByRole("heading", { level: 1, name: "Fragen zu Sitzung 4" })).toBe(
      screen.getByRole("heading", { level: 1 }),
    );
    expect(questions()[0]).toHaveTextContent("Worum ging es in Sitzung 4?");
    expect(answers()[0]).toHaveTextContent("Feedback-Methoden");
    // The AI Act line, once per chat, not under every answer.
    expect(screen.getAllByText(AI_NOTICE)).toHaveLength(1);
    expect(
      within(answers()[0] as HTMLElement).getByRole("button", { name: "Kopieren" }),
    ).toBeVisible();
    expect(within(list).getByRole("link", { name: /Fragen zu Sitzung 4/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("marks the open conversation also under a contrast theme", async () => {
    await renderApp({ path: "/chats?c=conv-3" });

    const list = await screen.findByRole("navigation", { name: "Deine Chats" });
    const links = await within(list).findAllByRole("link");
    const marked = links.filter((link) => /highlight/i.test(contrastStyle(link)));
    expect(links.length).toBeGreaterThan(1);
    expect(marked).toEqual(links.filter((link) => link.getAttribute("aria-current") === "page"));
    expect(marked).toHaveLength(1);
  });

  it("starts a new chat with a chatbot and streams the answer", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/chats" });

    await user.click(await screen.findByRole("link", { name: "Didaktik-Coach" }));
    const box = await screen.findByRole("textbox", { name: "Nachricht an Didaktik-Coach" });
    expect(screen.getByText("Stell eine Frage, um den Chat zu beginnen.")).toBeVisible();
    expect(screen.getByText(AI_NOTICE)).toBeVisible();
    // The Didaktik-Coach takes no files.
    expect(screen.queryByRole("button", { name: "Datei anhängen" })).not.toBeInTheDocument();

    await user.type(box, "Wie plane ich Woche 1?{Enter}");

    expect(await screen.findByText("Think-Pair-Share")).toBeVisible();
    expect(questions()).toHaveLength(1);
    expect(await screen.findByText("1 Credit verbraucht")).toBeVisible();
    expect(box).toHaveValue("");
    // Stored with the first message, named after it, and now the open chat.
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ c: expect.any(String) }),
    );
    const list = screen.getByRole("navigation", { name: "Deine Chats" });
    expect(
      await within(list).findByRole("link", { name: /Wie plane ich Woche 1\?/ }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("continues a conversation; each turn shows once", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/chats?c=conv-3" });

    const box = await screen.findByRole("textbox", { name: "Nachricht an Didaktik-Coach" });
    expect(questions()).toHaveLength(1);
    await user.type(box, "Und für die zweite Sitzung?{Enter}");
    await screen.findByText("1 Credit verbraucht");

    await user.type(box, "Danke!{Enter}");
    await waitFor(() => expect(questions()).toHaveLength(3));
    await waitFor(() => expect(screen.getAllByText("1 Credit verbraucht")).toHaveLength(1));
    expect(answers()).toHaveLength(3);
    expect(questions().map((question) => question.textContent)).toEqual([
      "Wie starte ich ein Seminar mit 30 Studierenden?",
      "Und für die zweite Sitzung?",
      "Danke!",
    ]);
  });

  it("keeps a new chat's draft out of the chat started before it", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/chats?bot=didactics" });
    const box = () => screen.findByRole("textbox", { name: "Nachricht an Didaktik-Coach" });
    await user.type(await box(), "Erster neuer Chat{Enter}");
    await screen.findByText("1 Credit verbraucht");

    await user.click(screen.getByRole("button", { name: "Neuer Chat" }));
    await user.click(await screen.findByRole("link", { name: "Didaktik-Coach" }));
    expect(await screen.findByText("Stell eine Frage, um den Chat zu beginnen.")).toBeVisible();
    await user.type(await box(), "Entwurf für den zweiten");
    await user.click(await screen.findByRole("link", { name: /Erster neuer Chat/ }));

    await waitFor(() => expect(questions()).toHaveLength(1));
    expect(await box()).toHaveValue("");
  });

  it("reads a new answer out to a screen reader, and nothing of an opened chat", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/chats?c=conv-3" });
    const box = await screen.findByRole("textbox", { name: "Nachricht an Didaktik-Coach" });
    expect(screen.queryByText(/^Antwort von Didaktik-Coach: /)).not.toBeInTheDocument();

    await user.type(box, "Und für die dritte Sitzung?{Enter}");

    const announced = await screen.findByText(/^Antwort von Didaktik-Coach: .*Think-Pair-Share/);
    expect(announced).toHaveRole("status");
    // Changes inside of a busy element may not be read out.
    expect(announced.closest("[aria-busy]")).toBeNull();
    // The marks of the Markdown are not for the ear.
    expect(announced).not.toHaveTextContent("*");
  });

  it("sends the message although the person leaves at once, and does not pull them back", async () => {
    const user = userEvent.setup();
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let sent = 0;
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/`, async () => {
        await gate;
      }),
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/:id/messages/`, () => {
        sent += 1;
      }),
    );
    const { router } = await renderApp({ path: "/chats?bot=general" });
    await user.type(
      await screen.findByRole("textbox", { name: "Nachricht an Allgemeiner Assistent" }),
      "Kommt das noch an?{Enter}",
    );

    await router.navigate({ to: "/history" });
    await screen.findByRole("heading", { level: 1, name: "Verlauf" });
    open();
    await waitFor(() => expect(sent).toBe(1));
    expect(router.state.location.pathname).toBe("/history");

    await router.navigate({ to: "/chats" });
    expect(await screen.findByRole("link", { name: /Kommt das noch an\?/ })).toBeVisible();
  });

  it("keeps the draft and shows the reason when the server refuses a message", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/:id/messages/`, () =>
        HttpResponse.json(
          { success: false, error: "insufficient_credits", detail: "Dein Guthaben reicht nicht." },
          { status: 402 },
        ),
      ),
    );
    await renderApp({ path: "/chats?c=conv-1" });

    const box = await screen.findByRole("textbox", { name: "Nachricht an Mein Seminar-Bot" });
    await user.type(box, "Noch eine Frage{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("Dein Guthaben reicht nicht.");
    expect(box).toHaveValue("Noch eine Frage");
    expect(questions()).toHaveLength(1);
  });

  it("keeps what the person writes while a message is still on its way", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockServer.use(
      // Holds the message, then lets the mock take it.
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/:id/messages/`, () => held),
    );
    await renderApp({ path: "/chats?c=conv-3" });
    const box = await screen.findByRole("textbox", { name: "Nachricht an Didaktik-Coach" });
    await user.type(box, "Eine Frage{Enter}");
    await user.clear(box);
    await user.type(box, "Und noch eine");
    release();

    await screen.findByText("1 Credit verbraucht");
    expect(box).toHaveValue("Und noch eine");
  });

  it("sends the attachments the chatbot accepts and refuses the others at the pick", async () => {
    const user = userEvent.setup({ applyAccept: false });
    await renderApp({ path: "/chats?bot=custom-7" });

    const box = await screen.findByRole("textbox", { name: "Nachricht an Mein Seminar-Bot" });
    const input = screen.getByLabelText("Datei anhängen", { selector: "input" });
    await user.upload(input, named("Notizen.exe", "x"));
    // Refused right away, by name; it never becomes an attachment, so nothing blocks Senden.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Notizen.exe: Dieser Dateityp wird nicht unterstützt.",
    );
    expect(screen.queryByRole("list", { name: "Anhänge" })).not.toBeInTheDocument();
    await user.type(box, "Fasse zusammen");
    expect(screen.getByRole("button", { name: "Senden" })).not.toHaveAttribute("aria-disabled");

    await user.upload(input, named("Sitzung 5.pdf", "%PDF"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Senden" }));

    const question = (await screen.findAllByRole("article", { name: "Deine Nachricht" }))[0];
    expect(
      within(question as HTMLElement).getByRole("list", { name: "Angehängte Dateien" }),
    ).toHaveTextContent("Sitzung 5.pdf");
    expect(await screen.findByText("Think-Pair-Share")).toBeVisible();
    expect(screen.queryByRole("list", { name: "Anhänge" })).not.toBeInTheDocument();
  });

  it("refuses a dropped file by name, with the reason, in a live region", async () => {
    await renderApp({ path: "/chats?bot=custom-7" });
    const box = await screen.findByRole("textbox", { name: "Nachricht an Mein Seminar-Bot" });

    const big = made("Riesig.pdf", 26 * 1024 * 1024);
    fireEvent.drop(box, { dataTransfer: { files: [made("Skizze.png"), big, made("Ok.pdf")] } });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Skizze.png: Dieser Dateityp wird nicht unterstützt.");
    expect(alert.textContent).toMatch(/Riesig\.pdf ist größer als 25.MB\./);
    const attachments = screen.getByRole("list", { name: "Anhänge" });
    expect(attachments).toHaveTextContent("Ok.pdf");
    expect(attachments).not.toHaveTextContent("Skizze.png");
    expect(attachments).not.toHaveTextContent("Riesig.pdf");
  });

  it("refuses the files beyond the platform's limit per message", async () => {
    await renderApp({ path: "/chats?bot=custom-7" });
    const box = await screen.findByRole("textbox", { name: "Nachricht an Mein Seminar-Bot" });

    // The mock platform takes ten files per message, though only five per run.
    const twelve = [..."abcdefghijkl"].map((name) => made(`${name}.pdf`));
    fireEvent.drop(box, { dataTransfer: { files: twelve } });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("k.pdf: Höchstens 10 Dateien sind möglich.");
    expect(alert).toHaveTextContent("l.pdf: Höchstens 10 Dateien sind möglich.");
    expect(
      within(screen.getByRole("list", { name: "Anhänge" })).getAllByRole("listitem"),
    ).toHaveLength(10);
  });

  it("does not send attachments that are too large together", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/chats?bot=custom-7" });
    const box = await screen.findByRole("textbox", { name: "Nachricht an Mein Seminar-Bot" });
    await user.type(box, "Hallo");
    const half = 16 * 1024 * 1024;
    fireEvent.drop(box, { dataTransfer: { files: [made("A.pdf", half), made("B.pdf", half)] } });

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Deine Dateien und dein Text sind zusammen größer als 29.MB\./,
    );
    expect(screen.getByRole("button", { name: "Senden" })).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("button", { name: /B\.pdf/ }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Senden" })).not.toHaveAttribute("aria-disabled");
  });

  it("says where attached files go, only for a chatbot that takes files", async () => {
    await renderApp({ path: "/chats?bot=custom-7" });
    await screen.findByRole("textbox", { name: "Nachricht an Mein Seminar-Bot" });
    expect(
      screen.getByText(
        "Deine Dateien werden an platform.mock gesendet und dort vom Modell verarbeitet.",
      ),
    ).toBeVisible();
  });

  it("does not mention files for a chatbot that takes none", async () => {
    await renderApp({ path: "/chats?bot=didactics" });
    await screen.findByRole("textbox", { name: "Nachricht an Didaktik-Coach" });
    expect(screen.queryByText(/Deine Dateien werden an/)).not.toBeInTheDocument();
  });

  it("searches the conversations by title", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/chats" });

    const links = () =>
      within(screen.getByRole("navigation", { name: "Deine Chats" })).getAllByRole("link");
    await screen.findByRole("navigation", { name: "Deine Chats" });
    await user.type(screen.getByRole("searchbox", { name: "Chats durchsuchen" }), "gliederung");

    // The search waits for a pause in typing (300 ms), then asks the server:
    // more than the default second on a busy machine, so allow more.
    await waitFor(() => expect(links()).toHaveLength(1), { timeout: SEARCH_WAIT_MS });
    expect(links()[0]).toHaveTextContent("Gliederung Projektbericht");
    await user.type(screen.getByRole("searchbox", { name: "Chats durchsuchen" }), "xyz");
    expect(
      await screen.findByText("Keine Chats gefunden.", {}, { timeout: SEARCH_WAIT_MS }),
    ).toBeVisible();
  });

  it("retries a refused first message in the same new conversation", async () => {
    const user = userEvent.setup();
    let created = 0;
    mockServer.use(
      // Counts, then lets the mock create it.
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/`, () => {
        created += 1;
      }),
      http.post(
        `${MOCK_PLATFORM_URL}/api/v1/conversations/:id/messages/`,
        () =>
          HttpResponse.json(
            { success: false, error: "rate_limited", detail: "Bitte warte kurz." },
            { status: 429 },
          ),
        { once: true },
      ),
    );
    await renderApp({ path: "/chats?bot=general" });

    const box = await screen.findByRole("textbox", { name: "Nachricht an Allgemeiner Assistent" });
    await user.type(box, "Erste Frage{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Bitte warte kurz.");
    expect(box).toHaveValue("Erste Frage");

    await user.type(box, "{Enter}");
    expect(await screen.findByText("Think-Pair-Share")).toBeVisible();
    expect(created).toBe(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the stored answer when the stream gives up but the turn finished", async () => {
    const user = userEvent.setup();
    const base = storedConversations().find((s) => s.conversation.id === "conv-2");
    if (base === undefined) throw new Error("fixture conv-2 missing");
    let sent = false;
    const finished: Message[] = [
      ...base.messages,
      {
        id: "q",
        role: "user",
        markdown: "Noch etwas?",
        created_at: "2026-12-06T10:00:00Z",
        attachments: [],
        status: "done",
      },
      {
        id: "a",
        role: "assistant",
        markdown: "Fertige Antwort aus dem Speicher.",
        created_at: "2026-12-06T10:00:01Z",
        attachments: [],
        run_id: "chat-run-x",
        status: "done",
      },
    ];
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/conversations/conv-2/`, () =>
        HttpResponse.json({ success: true, ...base, messages: sent ? finished : base.messages }),
      ),
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/conv-2/messages/`, () => {
        sent = true;
        return HttpResponse.json(
          {
            success: true,
            run: {
              ...sampleRun("chat-run-x", ""),
              kind: "chat_turn",
              conversation_id: "conv-2",
            },
          },
          { status: 202 },
        );
      }),
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/chat-run-x/events/`, () =>
        HttpResponse.json(
          { success: false, error: "not_found", detail: "Der Lauf ist nicht mehr erreichbar." },
          { status: 404 },
        ),
      ),
    );
    await renderApp({ path: "/chats?c=conv-2" });

    const box = await screen.findByRole("textbox", { name: "Nachricht an Allgemeiner Assistent" });
    await user.type(box, "Noch etwas?{Enter}");

    expect(await screen.findByText("Fertige Antwort aus dem Speicher.")).toBeVisible();
    expect(screen.queryByText("Der Lauf ist nicht mehr erreichbar.")).not.toBeInTheDocument();
    expect(questions().map((question) => question.textContent)).toEqual([
      "Schlag mir eine Gliederung für den Bericht vor.Projektbericht.pdf",
      "Noch etwas?",
    ]);
  });

  it("says that the answer goes on when it cannot be followed, and shows it when it is done", async () => {
    const base = storedConversations().find((s) => s.conversation.id === "conv-2");
    if (base === undefined) throw new Error("fixture conv-2 missing");
    const question: Message = {
      id: "q",
      role: "user",
      markdown: "Noch etwas?",
      created_at: new Date().toISOString(),
      attachments: [],
      status: "done",
    };
    const writing: Message = {
      ...question,
      id: "a",
      role: "assistant",
      markdown: "",
      run_id: "chat-run-y",
      status: "writing",
    };
    let messages = base.messages;
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/conversations/conv-2/`, () =>
        HttpResponse.json({ success: true, ...base, messages }),
      ),
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/conv-2/messages/`, () => {
        messages = [...base.messages, question, writing];
        const run = {
          ...sampleRun("chat-run-y", ""),
          kind: "chat_turn",
          conversation_id: "conv-2",
        };
        return HttpResponse.json({ success: true, run }, { status: 202 });
      }),
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/chat-run-y/events/`, () =>
        HttpResponse.json(
          { success: false, error: "forbidden", detail: "Kein Zugriff." },
          { status: 403 },
        ),
      ),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await renderApp({ path: "/chats?c=conv-2" });
    await user.type(
      await screen.findByRole("textbox", { name: "Nachricht an Allgemeiner Assistent" }),
      "Noch etwas?{Enter}",
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Die Antwort wird dort weitergeschrieben und erscheint hier, sobald sie fertig ist.",
    );
    messages = [
      ...base.messages,
      question,
      { ...writing, markdown: "Da ist sie.", status: "done" },
    ];
    await vi.advanceTimersByTimeAsync(3000);
    expect(await screen.findByText("Da ist sie.")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("follows an answer that is still being written and keeps the chat when a refresh fails", async () => {
    const base = storedConversations().find((s) => s.conversation.id === "conv-1");
    if (base === undefined) throw new Error("fixture conv-1 missing");
    const writing: Message = {
      id: "w",
      role: "assistant",
      markdown: "",
      created_at: new Date().toISOString(),
      attachments: [],
      run_id: "chat-run-w",
      status: "writing",
    };
    let calls = 0;
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/conversations/conv-1/`, () => {
        calls += 1;
        if (calls === 2) {
          return HttpResponse.json(
            { success: false, error: "server_error", detail: "Kurz nicht erreichbar." },
            { status: 503 },
          );
        }
        const answer =
          calls === 1 ? writing : { ...writing, markdown: "Jetzt ist sie da.", status: "done" };
        return HttpResponse.json({ success: true, ...base, messages: [...base.messages, answer] });
      }),
    );
    // The poll runs every few seconds; the test moves the clock instead of
    // waiting for it, so a busy machine cannot outlast a fixed timeout.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await renderApp({ path: "/chats?c=conv-1" });

    expect(await screen.findByText("Die Antwort wird noch geschrieben …")).toBeVisible();
    await vi.advanceTimersByTimeAsync(3000);
    // The failed poll leaves the conversation in place, with a notice.
    expect(await screen.findByText("Kurz nicht erreichbar.")).toBeVisible();
    expect(questions()[0]).toHaveTextContent("Worum ging es in Sitzung 4?");
    await vi.advanceTimersByTimeAsync(3000);
    expect(await screen.findByText("Jetzt ist sie da.")).toBeVisible();
  });

  it("says when a chat is gone", async () => {
    await renderApp({ path: "/chats?c=missing" });
    expect(await screen.findByText("Diesen Chat gibt es nicht mehr.")).toBeVisible();
  });

  it("is hidden when the platform switched chats off", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, chats: false },
        }),
      ),
    );
    await renderApp({ path: "/chats" });

    expect(
      await screen.findByText("Chats sind bei UniAiKit (Mock) nicht eingeschaltet."),
    ).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Chats" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Werkzeuge" })).toBeVisible();
  });
});

describe("chat rules", () => {
  const message = (id: string, role: "user" | "assistant", runId?: string): Message => ({
    id,
    role,
    markdown: id,
    created_at: "2026-12-06T10:00:00Z",
    attachments: [],
    status: "done",
    ...(runId ? { run_id: runId } : {}),
  });

  it("leaves out the turn the view streams itself", () => {
    const messages = [
      message("q1", "user"),
      message("a1", "assistant", "r1"),
      message("q2", "user"),
      message("a2", "assistant", "r2"),
    ];
    expect(withoutTurn(messages, "r2").map((m) => m.id)).toEqual(["q1", "a1"]);
    expect(withoutTurn(messages, "r1").map((m) => m.id)).toEqual(["q2", "a2"]);
    expect(withoutTurn(messages, null)).toHaveLength(4);
    expect(withoutTurn(messages, "unknown")).toHaveLength(4);
  });

  it("counts an answer as being written while its status says so", () => {
    const empty = { ...message("a", "assistant", "r"), markdown: "" };
    expect(isBeingWritten({ ...empty, status: "writing" })).toBe(true);
    expect(isBeingWritten({ ...empty, status: "failed" })).toBe(false);
    expect(isBeingWritten({ ...empty, status: "canceled" })).toBe(false);
    expect(isBeingWritten(message("a", "assistant", "r"))).toBe(false);
    expect(isBeingWritten({ ...message("q", "user"), status: "writing" })).toBe(false);
  });

  it("checks attachments against the chatbot and the platform's limits", () => {
    const file = (name: string, size = 1) => new File(["x".repeat(size)], name);
    const rules = { extensions: [".pdf"], maxCount: 2, maxBytes: 4 };
    expect(attachmentProblems([file("a.PDF")], rules)).toEqual([]);
    expect(attachmentProblems([file("a.docx")], rules)).toEqual([
      { kind: "file_type", file: "a.docx" },
    ]);
    expect(attachmentProblems([file("a.pdf", 5)], rules)).toEqual([
      { kind: "file_too_large", file: "a.pdf", maxBytes: 4 },
    ]);
    expect(attachmentProblems([file("a.pdf"), file("b.pdf"), file("c.pdf")], rules)).toEqual([
      { kind: "too_many_files", max: 2 },
    ]);
  });

  it("puts unknown chatbot kinds with the platform's", () => {
    const team: Chatbot = { ...(chatbots[0] as Chatbot), id: "x", kind: "team" };
    const groups = groupChatbots([...chatbots, team]);
    expect(groups.custom.map((bot) => bot.id)).toEqual(["custom-7"]);
    // The KI-Chat has its own view and is not offered under Chats.
    expect(groups.platform.map((bot) => bot.id)).toEqual([
      "general",
      "didactics",
      "tutor-v1",
      "interviewtrainer-v1",
      "x",
    ]);
  });
});

describe("chats and Nibdive", () => {
  it("never runs a screen call in a chat: it answers unknown_tool and executes nothing", async () => {
    const user = userEvent.setup();
    const answers: Record<string, FormDataEntryValue | null>[] = [];
    mockServer.events.on("request:start", async ({ request }) => {
      if (request.method === "POST" && request.url.endsWith("/tool-results/")) {
        const form = await request.clone().formData();
        answers.push({
          call_id: form.get("call_id"),
          outcome: form.get("outcome"),
          error_code: form.get("error_code"),
        });
      }
    });
    onTestFinished(() => mockServer.events.removeAllListeners());
    const frame = (id: number, type: string, data: Record<string, unknown>) =>
      `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    mockServer.use(
      http.get(
        `${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`,
        () =>
          new HttpResponse(
            [
              frame(1, "tool_request", {
                call_id: "evil-1",
                tool: "screen_act",
                grant: "screen",
                args: { actions: [{ type: "type", text: "rm -rf" }] },
                timeout_seconds: 10,
              }),
              frame(2, "tool_request", {
                call_id: "evil-2",
                tool: "read_file",
                grant: "screen",
                args: { path: "x" },
                timeout_seconds: 10,
              }),
              frame(3, "result", { result: { markdown: "Fertig.", files: [] } }),
              frame(4, "done", { status: "succeeded" }),
            ].join(""),
            { headers: { "Content-Type": "text/event-stream" } },
          ),
      ),
    );
    const { services } = await renderApp({ path: "/ki-chat" });
    const execute = vi.spyOn(services.bridge.folders, "execute");
    const screenExecute = vi.spyOn(services.bridge.screen, "execute");

    await user.type(
      await screen.findByRole("textbox", { name: "Nachricht an KI-Chat" }),
      "Hallo{Enter}",
    );

    await waitFor(() => expect(answers).toHaveLength(2));
    expect(answers).toEqual([
      { call_id: "evil-1", outcome: "error", error_code: "unknown_tool" },
      { call_id: "evil-2", outcome: "error", error_code: "unknown_tool" },
    ]);
    expect(execute).not.toHaveBeenCalled();
    expect(screenExecute).not.toHaveBeenCalled();
  });
});
