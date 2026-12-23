import { screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { historyRuns } from "@/mocks/fixtures";
import type { SaveFormat } from "@/platform/bridge";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { createFakeToolFolders, type FakeToolFolder } from "@/platform/fakeToolFolders";
import { mockServer, renderApp } from "@/test/renderApp";
import { isFilesResult, saveFormats } from "./saveResult";

// See toolFolders.test.tsx: a folder run builds Files of its own, which
// jsdom's `FormData.append` takes only as a Blob.
const append = FormData.prototype.append;
const appendAny = append as (this: FormData, ...args: unknown[]) => void;
beforeAll(() => {
  FormData.prototype.append = function (
    this: FormData,
    name: string,
    value: string | Blob,
    filename?: string,
  ) {
    const blob =
      typeof value === "string" || value instanceof Blob ? value : new Blob([filename ?? "file"]);
    if (filename === undefined) appendAny.call(this, name, blob);
    else appendAny.call(this, name, blob, filename);
  } as typeof FormData.prototype.append;
  mockServer.listen({ onUnhandledFrame: "error" });
});
afterEach(() => mockServer.resetHandlers());
afterAll(() => {
  mockServer.close();
  FormData.prototype.append = append;
});

const t = ((key: string) => key) as unknown as TFunction;
const decode = (bytes: unknown) => new TextDecoder().decode(bytes as Uint8Array);
const file = (id: string, filename: string) => ({
  id,
  filename,
  content_type: "application/pdf",
  size: null,
  url: `/${id}`,
});

const unsorted: FakeToolFolder = {
  path: String.raw`C:\Daten\unsortiert`,
  files: [
    { path: "Meier.pdf", bytes: "a" },
    { path: "Schmidt.pdf", bytes: "b" },
  ],
};
const sorted = (files: FakeToolFolder["files"] = []): FakeToolFolder => ({
  path: String.raw`C:\Daten\sortiert`,
  files,
});

/** Opens the folder pickers and picks the folder with the files to rename. */
async function pickInput(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: "Ganze Ordner verarbeiten" }));
  await user.click(await screen.findByRole("button", { name: "Ordner wählen" }));
  await screen.findByText(/2 passende Dateien/);
}

/** The renamer run on an input folder, without an output folder: the result is saved by hand. */
async function runRenamer(output: FakeToolFolder, formats?: SaveFormat[][], extension?: string) {
  const toolFolders = createFakeToolFolders({
    pick: (_tool, role) => (role === "input" ? unsorted : output),
  });
  const user = userEvent.setup();
  const app = await renderApp({
    path: "/tools/rename-literature-v1",
    toolFolders,
    chooseSaveFormat: (offered) => {
      formats?.push([...offered]);
      return offered.find((format) => format.extension === extension) ?? offered[0] ?? null;
    },
  });
  await pickInput(user);
  await user.click(screen.getByRole("button", { name: "Ausführen" }));
  const result = await screen.findByRole("region", { name: "Ergebnis" });
  await within(result).findByRole("list", { name: "Dateien des Ergebnisses" });
  return { ...app, toolFolders, user, result };
}

describe("a files result", () => {
  it("is recognized only with files, and its text is offered as its documents, never as its files", () => {
    const files = [file("1", "Hattie 2007 - The Power of Feedback.pdf")];
    expect(isFilesResult({ kind: "files", markdown: "x", files })).toBe(true);
    expect(isFilesResult({ kind: "files", markdown: "x", files: [] })).toBe(false);
    expect(isFilesResult({ kind: "text", markdown: "x", files })).toBe(false);
    expect(
      saveFormats(t, { kind: "files", markdown: "x", files }).map((format) => format.extension),
    ).toEqual(["md"]);
    const documents = [file("md", "Bericht.md"), file("docx", "Bericht.docx")];
    expect(
      saveFormats(t, { kind: "files", markdown: "x", files, documents }).map((f) => f.extension),
    ).toEqual(["md", "docx"]);
  });

  it("lists each file by its new name, keeps the report and saves one file under its own name", async () => {
    const formats: SaveFormat[][] = [];
    const { saveFile, user, result } = await runRenamer(sorted(), formats);

    expect(within(result).getByText("2 Dateien umbenannt.")).toBeVisible();
    const list = within(result).getByRole("list", { name: "Dateien des Ergebnisses" });
    expect(within(list).getByText("Umbenannt – Meier.pdf")).toBeVisible();
    expect(within(list).getByText("Umbenannt – Schmidt.pdf")).toBeVisible();

    await user.click(
      within(list).getByRole("button", { name: "Speichern: Umbenannt – Schmidt.pdf" }),
    );

    expect(
      await within(result).findByText("Gespeichert als Umbenannt – Schmidt.pdf"),
    ).toBeVisible();
    expect(saveFile).toHaveBeenCalledOnce();
    const [name, bytes] = saveFile.mock.calls[0] ?? [];
    expect(name).toBe("Umbenannt – Schmidt.pdf");
    // The bytes are the server's, unchanged.
    expect(decode(bytes)).toBe("mock Umbenannt – Schmidt.pdf");
    expect(formats.at(-1)?.map((format) => format.extension)).toEqual(["pdf"]);
  });

  it("saves the report as Markdown or as the document the server rendered of it", async () => {
    const formats: SaveFormat[][] = [];
    const { saveFile, user, result } = await runRenamer(sorted(), formats, "docx");

    await user.click(within(result).getByRole("button", { name: "Als Datei speichern" }));

    expect(
      await within(result).findByText("Gespeichert als Literatur umbenennen.docx"),
    ).toBeVisible();
    expect(formats.at(-1)?.map((format) => format.extension)).toEqual(["md", "docx", "pdf"]);
    const [name, bytes] = saveFile.mock.calls[0] ?? [];
    expect(name).toBe("Literatur umbenennen.docx");
    // The document's bytes, not those of a renamer's own PDF or the text.
    expect(decode(bytes)).toBe("mock Bericht.docx");
    expect(within(result).getByRole("button", { name: "Kopieren" })).toBeVisible();
  });

  it("saves all files into a chosen folder and numbers a name that exists", async () => {
    const { toolFolders, user, result } = await runRenamer(
      sorted([{ path: "Umbenannt – Meier.pdf" }]),
    );

    await user.click(within(result).getByRole("button", { name: "Alle speichern …" }));

    expect(await within(result).findByText("2 Dateien in „sortiert“ gespeichert.")).toBeVisible();
    expect(toolFolders.written.map((written) => [written.folder, written.fileName])).toEqual([
      [String.raw`C:\Daten\sortiert`, "Umbenannt – Meier (2).pdf"],
      [String.raw`C:\Daten\sortiert`, "Umbenannt – Schmidt.pdf"],
    ]);
    expect(decode(toolFolders.written[1]?.bytes)).toBe("mock Umbenannt – Schmidt.pdf");
    expect(within(result).getByRole("button", { name: "Ausgabeordner öffnen" })).toBeVisible();
  });

  it("does nothing when the person cancels the folder dialog", async () => {
    const toolFolders = createFakeToolFolders({
      pick: (_tool, role) => (role === "input" ? unsorted : null),
    });
    const user = userEvent.setup();
    await renderApp({ path: "/tools/rename-literature-v1", toolFolders });
    await pickInput(user);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const result = await screen.findByRole("region", { name: "Ergebnis" });

    await user.click(await within(result).findByRole("button", { name: "Alle speichern …" }));

    expect(toolFolders.written).toEqual([]);
    expect(within(result).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(result).queryByText(/gespeichert\./)).not.toBeInTheDocument();
  });

  it("reports the files that could not be written", async () => {
    const toolFolders = createFakeToolFolders({
      pick: (_tool, role) => (role === "input" ? unsorted : sorted()),
      failWritesTo: [sorted().path],
    });
    const user = userEvent.setup();
    const { saveFile } = await renderApp({ path: "/tools/rename-literature-v1", toolFolders });
    await pickInput(user);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const result = await screen.findByRole("region", { name: "Ergebnis" });

    await user.click(await within(result).findByRole("button", { name: "Alle speichern …" }));

    const alert = await within(result).findByRole("alert");
    expect(alert).toHaveTextContent(
      "2 Dateien konnten nicht gespeichert werden: Umbenannt – Meier.pdf, Umbenannt – Schmidt.pdf",
    );
    expect(alert).toHaveTextContent("Die Datei konnte nicht geschrieben werden.");
    expect(within(result).queryByText(/in „sortiert“ gespeichert/)).not.toBeInTheDocument();
    expect(saveFile).not.toHaveBeenCalled();
  });

  it("saves no program: it is named with the reason, the others are written", async () => {
    const files = [
      file("file-1", "Meier 2021.pdf.exe"),
      file("file-2", "Schmidt 2022.pdf"),
      file("file-3", "Weber 2023.LNK"),
    ];
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/`, () =>
        HttpResponse.json({
          success: true,
          run: { ...historyRuns()[0], result: { kind: "files", markdown: "3 Dateien.", files } },
        }),
      ),
      http.get(`${MOCK_PLATFORM_URL}/:fileId`, () => HttpResponse.arrayBuffer(new ArrayBuffer(1))),
    );
    const toolFolders = createFakeToolFolders({ pick: () => sorted() });
    const user = userEvent.setup();
    const { saveFile } = await renderApp({ path: "/history/hist-3", toolFolders });
    const reason = "Programme, Skripte und Verknüpfungen speichert die App nicht.";

    await user.click(await screen.findByRole("button", { name: "Alle speichern …" }));

    expect(await screen.findByText("1 Datei in „sortiert“ gespeichert.")).toBeVisible();
    expect(toolFolders.written.map((written) => written.fileName)).toEqual(["Schmidt 2022.pdf"]);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Meier 2021.pdf.exe, Weber 2023.LNK");
    expect(alert).toHaveTextContent(reason);

    const row = screen.getByText("Meier 2021.pdf.exe").closest("li") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: /^Speichern/ }));
    expect(await within(row).findByRole("alert")).toHaveTextContent(reason);
    expect(saveFile).not.toHaveBeenCalled();
  });
});

describe("a text result", () => {
  it("still offers Markdown and every document format the server rendered", async () => {
    const formats: SaveFormat[][] = [];
    const user = userEvent.setup();
    await renderApp({
      path: "/history/hist-3",
      chooseSaveFormat: (offered) => {
        formats.push([...offered]);
        return null;
      },
    });
    await user.click(await screen.findByRole("button", { name: "Als Datei speichern" }));
    expect(formats.at(-1)?.map((format) => format.extension)).toEqual(["md", "docx", "pdf"]);
    expect(screen.queryByRole("button", { name: "Alle speichern …" })).not.toBeInTheDocument();
  });
});
