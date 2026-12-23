import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHandlers } from "@/mocks/handlers";
import { multiFileTools } from "@/mocks/multiFileTools";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

/** A file the form can send: jsdom's FormData takes only jsdom's Blob. Its text is its name. */
const named = (name: string): File =>
  Object.assign(new Blob([name]), { name, lastModified: 1 }) as unknown as File;

const drop = (zone: HTMLElement, ...names: string[]) =>
  fireEvent.drop(zone, { dataTransfer: { files: names.map(named) } });

/**
 * A platform that offers the multi-file tools and checks the slots of a run
 * as the real one does. Returns what each run sent: `[part, file name]`.
 */
function offerMultiFileTools() {
  const sent: [string, string][][] = [];
  mockServer.use(
    http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/`, async ({ request }) => {
      const files: [string, string][] = [];
      for (const [part, value] of await request.clone().formData()) {
        if (part.startsWith("files") && typeof value !== "string") {
          files.push([part, await value.text()]);
        }
      }
      sent.push(files);
      // No answer: the mock platform's own handler takes the run.
    }),
    ...createHandlers({ frameDelayMs: 0, catalog: multiFileTools }),
  );
  return sent;
}

/** The document a tool names, as its own group of the form. */
const documentGroup = (name: string) => screen.findByRole("group", { name });

const fileZone = (document: HTMLElement) =>
  within(document).getByRole("group", { name: "Datei hierher ziehen oder auswählen" });

async function expectResult() {
  const result = await screen.findByRole("region", { name: "Ergebnis" });
  expect(await within(result).findByText("wichtigsten Ergebnisse")).toBeVisible();
}

describe("a tool that takes several files", () => {
  it.each(multiFileTools.map((tool) => [tool.name, tool] as const))(
    "sends every file of „%s“ in its slot",
    async (_name, tool) => {
      const user = userEvent.setup();
      const sent = offerMultiFileTools();
      await renderApp({ path: `/tools/${tool.id}` });
      const { extensions, slots = [] } = tool.accepts.files;
      const [type] = extensions;
      const expected: [string, string][] = [];

      if (slots.length === 1) {
        // One upload for any number of files.
        const zone = await screen.findByRole("group", {
          name: "Dateien hierher ziehen oder auswählen",
        });
        drop(zone, `Eins${type}`, `Zwei${type}`);
        for (const file of [`Eins${type}`, `Zwei${type}`]) {
          expected.push([`files[${slots[0]?.name}]`, file]);
        }
      } else {
        for (const [index, slot] of slots.entries()) {
          const document = await documentGroup(slot.required ? `${slot.label} *` : slot.label);
          drop(fileZone(document), `Datei ${index}${type}`);
          expected.push([`files[${slot.name}]`, `Datei ${index}${type}`]);
        }
      }
      await user.click(screen.getByRole("button", { name: "Ausführen" }));

      await expectResult();
      expect(sent).toEqual([expected]);
    },
  );

  it("says which document is missing instead of running", async () => {
    const user = userEvent.setup();
    const sent = offerMultiFileTools();
    await renderApp({ path: "/tools/documentcomparison-v1" });
    const original = await documentGroup("Dokument A (Original / Ausgangsdokument) *");
    const other = await documentGroup("Dokument B (Vergleichsdokument) *");

    drop(fileZone(original), "Alt.pdf");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    expect(await within(other).findByRole("alert")).toHaveTextContent("Wähle eine Datei aus.");
    expect(within(original).queryByRole("alert")).not.toBeInTheDocument();
    expect(sent).toEqual([]);

    drop(fileZone(other), "Neu.docx");
    expect(within(other).queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    await expectResult();
    expect(sent).toEqual([
      [
        ["files[document_a]", "Alt.pdf"],
        ["files[document_b]", "Neu.docx"],
      ],
    ]);
  });

  it("runs with the required document alone when the others are optional", async () => {
    const user = userEvent.setup();
    const sent = offerMultiFileTools();
    await renderApp({ path: "/tools/okfgenerator-v1" });

    drop(fileZone(await documentGroup("Dokument 1 *")), "Skript.epub");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    await expectResult();
    expect(sent).toEqual([[["files[document_1]", "Skript.epub"]]]);
  });

  it("offers a folder only where every file goes to the same place", async () => {
    offerMultiFileTools();
    const { router } = await renderApp({ path: "/tools/documentcomparison-v1" });
    await documentGroup("Dokument B (Vergleichsdokument) *");
    const folders = "Ganze Ordner verarbeiten";
    expect(screen.queryByRole("button", { name: folders })).not.toBeInTheDocument();

    await router.navigate({ to: "/tools/$toolId", params: { toolId: "kursfeedback-v1" } });
    expect(await screen.findByRole("button", { name: folders })).toBeVisible();
  });
});
