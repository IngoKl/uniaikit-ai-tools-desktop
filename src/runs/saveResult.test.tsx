import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sampleAnswer } from "@/mocks/fixtures";
import type { SaveFormat } from "@/platform/bridge";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { extensionOf, saveFormats } from "./saveResult";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const t = ((key: string) => key) as unknown as TFunction;
const decode = (bytes: unknown) => new TextDecoder().decode(bytes as Uint8Array);
const pick =
  (extension: string) =>
  (formats: readonly SaveFormat[]): SaveFormat | null =>
    formats.find((format) => format.extension === extension) ?? null;

describe("save formats", () => {
  it("offers Markdown first, then each type the server rendered once", () => {
    const formats = saveFormats(t, {
      markdown: "# x",
      files: [
        { id: "1", filename: "a.DOCX", content_type: "", size: null, url: "/1" },
        { id: "2", filename: "a.pdf", content_type: "", size: null, url: "/2" },
        { id: "3", filename: "b.docx", content_type: "", size: null, url: "/3" },
        { id: "4", filename: "no-extension", content_type: "", size: null, url: "/4" },
        { id: "5", filename: "weird.ex/e", content_type: "", size: null, url: "/5" },
      ],
    });
    expect(formats.map((format) => format.extension)).toEqual(["md", "docx", "pdf"]);
    expect(formats[1]?.label).toBe("save.formats.docx");
  });

  it("reads extensions", () => {
    expect(extensionOf("Bericht – Zusammenfassung.DOCX")).toBe("docx");
    expect(extensionOf("v1.2 Notizen.md")).toBe("md");
    expect(extensionOf(".hidden")).toBe("");
    expect(extensionOf("plain")).toBe("");
  });
});

describe("Als Datei speichern", () => {
  it("saves a fresh result as Markdown under the tool's name", async () => {
    const user = userEvent.setup();
    const { saveFile } = await renderApp({ path: "/tools/proofread-v1" });

    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Ein Text.");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await user.click(await screen.findByRole("button", { name: "Als Datei speichern" }));

    // The mock suggests „Zusammenfassung“ for every run.
    expect(await screen.findByText("Gespeichert als Zusammenfassung.md")).toBeVisible();
    expect(screen.getByRole("button", { name: "Im Ordner zeigen" })).toBeVisible();
    expect(saveFile).toHaveBeenCalledOnce();
    const [name, bytes] = saveFile.mock.calls[0] ?? [];
    expect(name).toBe("Zusammenfassung.md");
    expect(decode(bytes)).toBe(sampleAnswer.join(""));
  });

  it("downloads the document the server rendered", async () => {
    const user = userEvent.setup();
    const { saveFile } = await renderApp({
      path: "/history/hist-3",
      chooseSaveFormat: pick("docx"),
    });

    await user.click(await screen.findByRole("button", { name: "Als Datei speichern" }));

    expect(
      await screen.findByText("Gespeichert als Projektbericht – Zusammenfassung.docx"),
    ).toBeVisible();
    const [, bytes] = saveFile.mock.calls[0] ?? [];
    expect(decode(bytes)).toBe("mock Projektbericht – Zusammenfassung.docx");
  });

  it("does nothing when the person cancels the dialog", async () => {
    const user = userEvent.setup();
    const { saveFile } = await renderApp({ path: "/history/hist-3", chooseSaveFormat: () => null });

    await user.click(await screen.findByRole("button", { name: "Als Datei speichern" }));

    expect(saveFile).not.toHaveBeenCalled();
    expect(screen.queryByText(/Gespeichert als/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the server's reason when the download fails", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/files/:fileId/`, () =>
        HttpResponse.json(
          { success: false, error: "not_found", detail: "Diese Datei gibt es nicht mehr." },
          { status: 404 },
        ),
      ),
    );
    const { saveFile } = await renderApp({
      path: "/history/hist-3",
      chooseSaveFormat: pick("docx"),
    });

    await user.click(await screen.findByRole("button", { name: "Als Datei speichern" }));

    const result = screen.getByRole("region", { name: "Ergebnis" });
    expect(await within(result).findByRole("alert")).toHaveTextContent(
      "Diese Datei gibt es nicht mehr.",
    );
    expect(saveFile).not.toHaveBeenCalled();
  });
});
