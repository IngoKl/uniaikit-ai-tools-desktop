import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { clientConfig, newConversation } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { buildMaterialForm, groupChatbots, isMaterialChatbot } from "./chats";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

// jsdom's FormData takes only jsdom's Blob; the name is set on a Blob (see chats.test.tsx).
const named = (name: string, content: string): File =>
  Object.assign(new Blob([content]), { name }) as unknown as File;

const file = (name: string): File => named(name, "x");

describe("the multipart form of a material chat", () => {
  it("carries each slot's file, the pasted text of the others and the settings", () => {
    const form = buildMaterialForm({
      chatbotId: "interviewtrainer-v1",
      files: { application: file("CV.pdf") },
      texts: { application: "ignored: the file wins", job_posting: "Wir suchen …", empty: "  " },
      fieldValues: { role: "strict" },
    });
    expect([...form.keys()].sort()).toEqual([
      "chatbot_id",
      "field_values",
      "files[application]",
      "texts",
    ]);
    expect(form.get("chatbot_id")).toBe("interviewtrainer-v1");
    expect(JSON.parse(String(form.get("texts")))).toEqual({ job_posting: "Wir suchen …" });
    expect(JSON.parse(String(form.get("field_values")))).toEqual({ role: "strict" });
  });

  it("knows which chatbots start from material", () => {
    const tutor = { id: "t", material: { slots: [] } } as never;
    expect(isMaterialChatbot(tutor)).toBe(true);
    expect(isMaterialChatbot({ id: "plain" } as never)).toBe(false);
    expect(isMaterialChatbot(undefined)).toBe(false);
    expect(groupChatbots([tutor]).platform).toHaveLength(1);
  });
});

describe("Chats with material", () => {
  it("offers the material chatbots like the others", async () => {
    await renderApp({ path: "/chats" });
    expect(await screen.findByRole("link", { name: /^Tutor/ })).toBeVisible();
    expect(screen.getByRole("link", { name: /^Interviewtrainer/ })).toBeVisible();
  });

  it("asks for the document first, then opens the chat with its material listed", async () => {
    const user = userEvent.setup({ applyAccept: false });
    await renderApp({ path: "/chats?bot=tutor-v1" });

    const form = await screen.findByRole("form", { name: "Tutor" });
    expect(within(form).getByText(/arbeitet mit deinem Material/)).toBeVisible();
    // No message box yet: the chat does not exist before its material.
    expect(screen.queryByRole("textbox", { name: "Nachricht an Tutor" })).not.toBeInTheDocument();
    expect(within(form).getByRole("combobox", { name: "Niveau" })).toBeVisible();

    // Required: nothing is sent without it.
    await user.click(within(form).getByRole("button", { name: "Lernen starten" }));
    expect(
      await within(form).findByText("Wähle eine Datei oder füge einen Text ein."),
    ).toBeVisible();

    const bodies: FormData[] = [];
    mockServer.events.on("request:start", async ({ request }) => {
      if (request.method === "POST" && request.url.endsWith("/api/v1/conversations/")) {
        bodies.push(await request.clone().formData());
      }
    });
    await user.upload(
      within(form).getByLabelText("Datei auswählen", { selector: "input" }),
      named("Skript.pdf", "%PDF"),
    );
    expect(within(form).getByText("Skript.pdf")).toBeVisible();
    await user.click(within(form).getByRole("button", { name: "Lernen starten" }));

    // The chat is open: its material by name, the transparency line and the message box.
    const material = await screen.findByRole("list", { name: "Material dieses Chats" });
    expect(material).toHaveTextContent(/^Lernmaterial: /);
    expect(await screen.findByRole("textbox", { name: "Nachricht an Tutor" })).toBeVisible();
    expect(screen.queryByRole("form", { name: "Tutor" })).not.toBeInTheDocument();

    expect(bodies).toHaveLength(1);
    const sent = bodies[0] as FormData;
    expect(sent.get("chatbot_id")).toBe("tutor-v1");
    expect(sent.get("files[material]")).not.toBeNull();
    expect(JSON.parse(String(sent.get("field_values")))).toEqual({ level: "beginner" });
  });

  it("does not start with documents that are too large together", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          // 1 MiB is kept for the rest of the request: 10 bytes are left.
          upload: { ...clientConfig.upload, max_request_bytes: 1024 * 1024 + 10 },
        }),
      ),
    );
    await renderApp({ path: "/chats?bot=interviewtrainer-v1" });
    const form = await screen.findByRole("form", { name: "Interviewtrainer" });
    const [first, second] = within(form).getAllByLabelText("Datei auswählen", {
      selector: "input",
    });
    await user.upload(first as HTMLElement, named("CV.pdf", "123456"));
    expect(within(form).queryByRole("alert")).not.toBeInTheDocument();
    await user.upload(second as HTMLElement, named("Stelle.pdf", "123456"));
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Deine Dateien sind zusammen größer als",
    );
  });

  it("lists the documents of a stored material chat by label and file name", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/conversations/conv-mat-1/`, () =>
        HttpResponse.json({
          success: true,
          conversation: {
            ...newConversation("conv-mat-1", "interviewtrainer-v1", "Vorstellungsgespräch", [
              { label: "Bewerbungsunterlagen", filename: "Lebenslauf.pdf" },
              { label: "Stellenanzeige", filename: "" },
            ]),
          },
          messages: [],
        }),
      ),
    );
    await renderApp({ path: "/chats?c=conv-mat-1" });

    const material = await screen.findByRole("list", { name: "Material dieses Chats" });
    expect(
      within(material)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Bewerbungsunterlagen: Lebenslauf.pdf", "Stellenanzeige: eingefügter Text"]);
    // The header's own row holds the title and controls; the material is a row below it.
    expect(material.closest("h1")).toBeNull();
  });

  it("takes pasted text for a slot, the settings and the chatbot's own start label", async () => {
    const user = userEvent.setup({ applyAccept: false });
    await renderApp({ path: "/chats?bot=interviewtrainer-v1" });

    const form = await screen.findByRole("form", { name: "Interviewtrainer" });
    expect(within(form).getByText("Bewerbungsunterlagen *")).toBeVisible();
    // The optional slot needs nothing.
    await user.type(within(form).getAllByRole("textbox")[0] as HTMLElement, "Ich bin Ada.");
    await user.selectOptions(within(form).getByRole("combobox", { name: "Rolle" }), "strict");
    await user.click(within(form).getByRole("button", { name: "Interview starten" }));

    const material = await screen.findByRole("list", { name: "Material dieses Chats" });
    expect(material).toHaveTextContent("Bewerbungsunterlagen: eingefügter Text");
    expect(material).not.toHaveTextContent("Stellenanzeige");
  });

  it("refuses a file the chatbot cannot read, by name, before anything is sent", async () => {
    const user = userEvent.setup({ applyAccept: false });
    await renderApp({ path: "/chats?bot=tutor-v1" });
    const form = await screen.findByRole("form", { name: "Tutor" });

    await user.upload(
      within(form).getByLabelText("Datei auswählen", { selector: "input" }),
      named("Programm.exe", "x"),
    );
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Programm.exe: Dieser Dateityp wird nicht unterstützt.",
    );
  });

  it("shows the platform's reason and keeps the form when it refuses", async () => {
    const user = userEvent.setup({ applyAccept: false });
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/conversations/`, async ({ request }) => {
        await request.arrayBuffer();
        return HttpResponse.json(
          { success: false, error: "insufficient_credits", detail: "Dein Guthaben reicht nicht." },
          { status: 402 },
        );
      }),
    );
    await renderApp({ path: "/chats?bot=tutor-v1" });
    const form = await screen.findByRole("form", { name: "Tutor" });
    await user.upload(
      within(form).getByLabelText("Datei auswählen", { selector: "input" }),
      named("Skript.pdf", "%PDF"),
    );
    await user.click(within(form).getByRole("button", { name: "Lernen starten" }));

    expect(await within(form).findByRole("alert")).toHaveTextContent(/Guthaben/);
    expect(within(form).getByText("Skript.pdf")).toBeVisible();
    await waitFor(() =>
      expect(within(form).getByRole("button", { name: "Lernen starten" })).toBeEnabled(),
    );
  });

  it("has no bare link in what it adds: the form and the material row are buttons and text", async () => {
    const user = userEvent.setup({ applyAccept: false });
    await renderApp({ path: "/chats?bot=tutor-v1" });
    const form = await screen.findByRole("form", { name: "Tutor" });
    expect(form.querySelector("a")).toBeNull();

    await user.upload(
      within(form).getByLabelText("Datei auswählen", { selector: "input" }),
      named("Skript.pdf", "%PDF"),
    );
    await user.click(within(form).getByRole("button", { name: "Lernen starten" }));
    const material = await screen.findByRole("list", { name: "Material dieses Chats" });
    expect(material.querySelector("a")).toBeNull();
  });
});
