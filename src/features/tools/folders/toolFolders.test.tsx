import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import {
  createFakeToolFolders,
  type FakeToolFolder,
  type FakeToolFoldersOptions,
} from "@/platform/fakeToolFolders";
import { mockServer, renderApp } from "@/test/renderApp";

// The test setup makes the global `File` Node's, for the mocks' multipart
// parser, and jsdom's `FormData.append(name, file, filename)` takes only a
// jsdom Blob. A folder run builds Files of its own, so while these tests
// run, `append` turns such a File into a Blob of the same name.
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

const PATH = "/tools/rename-literature-v1";

const pdfs = (...names: string[]) => names.map((path) => ({ path, bytes: `bytes of ${path}` }));

const unsorted = (files = pdfs("Meier.pdf", "Schmidt.pdf")): FakeToolFolder => ({
  path: String.raw`C:\Daten\unsortiert`,
  files: [...files, { path: "Notizen.txt", bytes: "x" }],
});
const sorted = (files: FakeToolFolder["files"] = []): FakeToolFolder => ({
  path: String.raw`C:\Daten\sortiert`,
  files,
});

function fakeFolders(
  input: FakeToolFolder,
  output: FakeToolFolder,
  rest: FakeToolFoldersOptions = {},
) {
  return createFakeToolFolders({
    pick: (_tool, role) => (role === "input" ? input : output),
    ...rest,
  });
}

/** The tool page with both folders picked. */
async function pickBoth(
  input: FakeToolFolder,
  output: FakeToolFolder,
  rest?: FakeToolFoldersOptions,
  strict = false,
) {
  const toolFolders = fakeFolders(input, output, rest);
  const user = userEvent.setup();
  const app = await renderApp({ path: PATH, toolFolders, strict });
  await user.click(await screen.findByRole("button", { name: "Ganze Ordner verarbeiten" }));
  await user.click(await screen.findByRole("button", { name: "Ordner wählen" }));
  await user.click(screen.getByRole("button", { name: "Ausgabeordner wählen" }));
  return { ...app, toolFolders, user };
}

describe("a tool page with folders", () => {
  it("keeps the folder pickers closed until the person wants a folder", async () => {
    const user = userEvent.setup();
    await renderApp({ path: PATH, toolFolders: createFakeToolFolders() });
    const disclosure = await screen.findByRole("button", { name: "Ganze Ordner verarbeiten" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("group", { name: "Eingabeordner" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Ordnerpfade und Dateiinhalte/)).not.toBeInTheDocument();

    await user.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("group", { name: "Eingabeordner" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Ausgabeordner" })).toBeVisible();

    await user.click(disclosure);
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Eingabeordner" })).not.toBeInTheDocument(),
    );
  });

  it.each([
    {
      change: "has more files than one run takes",
      files: pdfs("a.pdf", "b.pdf", "c.pdf", "d.pdf"),
      says: /Für mehrere Läufe brauchst du/,
    },
    { change: "is empty", files: [], says: /liegen keine passenden Dateien/ },
  ])(
    "opens the pickers when the folder $change by now and no run can start",
    async ({ files, says }) => {
      const input = unsorted(pdfs("a.pdf", "b.pdf", "c.pdf"));
      const user = userEvent.setup();
      const { router } = await renderApp({ path: PATH, toolFolders: fakeFolders(input, sorted()) });
      const disclosure = () => screen.findByRole("button", { name: "Ganze Ordner verarbeiten" });
      await user.click(await disclosure());
      await user.click(await screen.findByRole("button", { name: "Ordner wählen" }));
      await screen.findByText(/3 passende Dateien/);
      // The person may close it; the folder stays chosen.
      await user.click(await disclosure());
      expect(await disclosure()).toHaveAttribute("aria-expanded", "false");

      await router.navigate({ to: "/tools" });
      await screen.findByRole("searchbox", { name: "Werkzeuge durchsuchen" });
      input.files = files;
      await router.navigate({ to: "/tools/$toolId", params: { toolId: "rename-literature-v1" } });

      await waitFor(async () =>
        expect(await disclosure()).toHaveAttribute("aria-expanded", "true"),
      );
      expect(await screen.findByText(says)).toBeVisible();
    },
  );

  it("lists the folder's matching files, then runs them and writes the results into the output folder", async () => {
    const { toolFolders, user } = await pickBoth(unsorted(), sorted());

    const input = screen.getByRole("group", { name: "Eingabeordner" });
    expect(await within(input).findByText(/2 passende Dateien/)).toBeVisible();
    expect(within(input).getByText(String.raw`C:\Daten\unsortiert`)).toBeVisible();
    // Notizen.txt is of another type: only counted, never sent.
    expect(within(input).getByText(/1 weitere Datei hat einen anderen Typ/)).toBeVisible();
    expect(within(input).getByText(/ein Lauf nimmt bis zu 3 Dateien/)).toBeVisible();
    expect(
      screen.getByText(/nur die Dateien, die du ausführst, gehen an platform\.mock/),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText("2 Dateien in „sortiert“ gespeichert.")).toBeVisible();
    expect(toolFolders.written.map((file) => [file.folder, file.fileName])).toEqual([
      [String.raw`C:\Daten\sortiert`, "Umbenannt – Meier.pdf"],
      [String.raw`C:\Daten\sortiert`, "Umbenannt – Schmidt.pdf"],
    ]);
    // The bytes are the server's, unchanged.
    expect(new TextDecoder().decode(toolFolders.written[0]?.bytes)).toBe(
      "mock Umbenannt – Meier.pdf",
    );
    expect(within(summary).getByRole("button", { name: "Ausgabeordner öffnen" })).toBeVisible();
    // The tool's result text, as usual.
    expect(await screen.findByText("2 Dateien umbenannt.")).toBeVisible();
  });

  it("finishes under StrictMode, which mounts every component twice as `npm run dev` does", async () => {
    const { toolFolders, user } = await pickBoth(unsorted(), sorted(), undefined, true);
    await screen.findByText(/2 passende Dateien/);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText("2 Dateien in „sortiert“ gespeichert.")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Ausführen" })).toBeVisible();
    expect(toolFolders.written).toHaveLength(2);
  });

  it("never overwrites: a name that exists gets a number", async () => {
    const { toolFolders, user } = await pickBoth(
      unsorted(pdfs("Meier.pdf")),
      sorted([{ path: "Umbenannt – Meier.pdf" }]),
    );
    await screen.findByText(/1 passende Datei/);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await screen.findByText("1 Datei in „sortiert“ gespeichert.");
    expect(toolFolders.written.map((file) => file.fileName)).toEqual(["Umbenannt – Meier (2).pdf"]);
  });

  it("includes subfolders only when asked", async () => {
    const { user } = await pickBoth(unsorted(pdfs("Meier.pdf", "alt/Schmidt.pdf")), sorted());
    const input = screen.getByRole("group", { name: "Eingabeordner" });
    expect(await within(input).findByText(/1 passende Datei/)).toBeVisible();
    await user.click(within(input).getByRole("checkbox", { name: "Unterordner einbeziehen" }));
    expect(await within(input).findByText(/2 passende Dateien/)).toBeVisible();
  });

  it("runs a folder over the limit in parts, one run after the other, and says so first", async () => {
    const five = pdfs("a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf");
    const { toolFolders, user } = await pickBoth(unsorted(five), sorted());
    expect(await screen.findByText(/Das Werkzeug nimmt 3 Dateien pro Lauf/)).toBeVisible();
    expect(screen.getByText(/in 2 Läufen nacheinander/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "In 2 Teilen ausführen" }));

    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText("5 Dateien in „sortiert“ gespeichert.")).toBeVisible();
    expect(within(summary).getByText("2 von 2 Läufen beendet.")).toBeVisible();
    expect(toolFolders.written).toHaveLength(5);
  });

  it("starts no run and cancels none when canceled while the next part is being read", async () => {
    const posts: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.method === "POST") posts.push(new URL(request.url).pathname);
    });
    const four = pdfs("a.pdf", "b.pdf", "c.pdf", "d.pdf");
    const { toolFolders, user } = await pickBoth(unsorted(four), sorted());
    const read = toolFolders.bridge.read;
    const reads: string[] = [];
    let release = () => {};
    toolFolders.bridge.read = async (folder, path) => {
      reads.push(path);
      if (path === "d.pdf") await new Promise<void>((resolve) => (release = resolve));
      return read(folder, path);
    };
    await user.click(await screen.findByRole("button", { name: "In 2 Teilen ausführen" }));
    await waitFor(() => expect(reads).toContain("d.pdf"));
    await user.click(screen.getByRole("button", { name: "Stopp" }));
    release();

    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText(/^Abgebrochen/)).toBeVisible();
    expect(within(summary).getByText(/^d\.pdf: /)).toBeVisible();
    expect(posts.filter((path) => path === "/api/v1/runs/")).toHaveLength(1);
    expect(posts.filter((path) => path.endsWith("/cancel/"))).toEqual([]);
    expect(toolFolders.written).toHaveLength(3);
    mockServer.events.removeAllListeners();
  });

  it("says which subfolders lie too deep, before and after the run", async () => {
    const input = { ...unsorted(), skipped: [{ path: "a/b/c", reason: "too_deep" }] };
    const { user } = await pickBoth(input, sorted());
    expect(
      await screen.findByText("1 Ordner liegt zu tief verschachtelt und wird nicht durchsucht."),
    ).toBeVisible();
    expect(screen.queryByText(/wird übersprungen/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(
      await within(summary).findByText("a/b/c: zu tief verschachtelt, nicht durchsucht"),
    ).toBeVisible();
  });

  it("goes on with the folder while the person is in another view", async () => {
    let answer = () => {};
    const gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`, async () => {
        await gate;
      }),
    );
    const seven = pdfs("a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf", "f.pdf", "g.pdf");
    const { router, toolFolders, user } = await pickBoth(unsorted(seven), sorted());
    await user.click(await screen.findByRole("button", { name: "In 3 Teilen ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText(/^Teil 1 von 3/)).toBeVisible();

    await router.navigate({ to: "/history" });
    await screen.findByRole("heading", { level: 1, name: "Verlauf" });
    expect(screen.queryByRole("region", { name: "Ordner-Lauf" })).not.toBeInTheDocument();
    answer();
    await waitFor(() => expect(toolFolders.written).toHaveLength(7));

    await router.navigate({ to: "/tools/$toolId", params: { toolId: "rename-literature-v1" } });
    const done = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(done).findByText("7 Dateien in „sortiert“ gespeichert.")).toBeVisible();
    expect(within(done).getByText("3 von 3 Läufen beendet.")).toBeVisible();
  });

  it("lists the folder again each time the page is opened", async () => {
    const input = unsorted();
    const { router } = await pickBoth(input, sorted());
    expect(await screen.findByText(/2 passende Dateien/)).toBeVisible();

    await router.navigate({ to: "/tools" });
    await screen.findByRole("searchbox", { name: "Werkzeuge durchsuchen" });
    input.files?.push(...pdfs("Neu.pdf"));
    await router.navigate({ to: "/tools/$toolId", params: { toolId: "rename-literature-v1" } });

    expect(await screen.findByText(/3 passende Dateien/)).toBeVisible();
  });

  it("leaves a file over the size limit out by name and sends the rest", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          upload: { max_file_bytes: 20, max_files_per_run: 5 },
        }),
      ),
    );
    const input = unsorted([
      { path: "klein.pdf", bytes: "kurz" },
      { path: "gross.pdf", bytes: "x".repeat(40) },
    ]);
    const { toolFolders, user } = await pickBoth(input, sorted());
    expect(
      await screen.findByText(/1 Datei ist größer als 20 .* und wird nicht gesendet: gross\.pdf/),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText("1 Datei in „sortiert“ gespeichert.")).toBeVisible();
    expect(within(summary).getByText(/gross\.pdf: größer als/)).toBeVisible();
    expect(toolFolders.written.map((file) => file.fileName)).toEqual(["Umbenannt – klein.pdf"]);
  });

  it("splits a folder whose files are too large together, and says why", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          // 1 MiB is kept for the rest of the request: 50 bytes are left for the files.
          upload: { max_file_bytes: 40, max_files_per_run: 5, max_request_bytes: 1024 * 1024 + 50 },
        }),
      ),
    );
    const input = unsorted(
      ["a.pdf", "b.pdf", "c.pdf"].map((path) => ({ path, bytes: "x".repeat(20) })),
    );
    const { toolFolders, user } = await pickBoth(input, sorted());
    expect(
      await screen.findByText(/Ein Lauf nimmt zusammen bis zu 50 .* in 2 Läufen nacheinander/),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "In 2 Teilen ausführen" }));
    expect(await screen.findByText("3 Dateien in „sortiert“ gespeichert.")).toBeVisible();
    expect(toolFolders.written).toHaveLength(3);
  });

  it("refuses when every file is too large", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({ ...clientConfig, upload: { max_file_bytes: 2, max_files_per_run: 5 } }),
      ),
    );
    const { toolFolders, user } = await pickBoth(unsorted(pdfs("gross.pdf")), sorted());
    expect(await screen.findByText(/Es gibt nichts zu senden/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    expect(screen.queryByRole("region", { name: "Ordner-Lauf" })).not.toBeInTheDocument();
    expect(toolFolders.written).toEqual([]);
  });

  it("refuses the same folder for input and output", async () => {
    const { toolFolders, user } = await pickBoth(unsorted(), unsorted());
    expect(await screen.findByText(/derselbe Ordner/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    expect(screen.queryByRole("region", { name: "Ordner-Lauf" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Ergebnis" })).not.toBeInTheDocument();
    expect(toolFolders.written).toEqual([]);
  });

  it("warns, but allows it, when the output lies inside the input", async () => {
    const { toolFolders, user } = await pickBoth(unsorted(pdfs("Meier.pdf")), {
      path: String.raw`C:\Daten\unsortiert\sortiert`,
      files: [],
    });
    expect(await screen.findByText(/liegt im Eingabeordner/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await screen.findByText("1 Datei in „sortiert“ gespeichert.");
    expect(toolFolders.written).toHaveLength(1);
  });

  it("offers the last folders of the tool again", async () => {
    const toolFolders = createFakeToolFolders({
      remembered: { "rename-literature-v1": { input: unsorted(), output: sorted() } },
    });
    await renderApp({ path: PATH, toolFolders });
    const input = await screen.findByRole("group", { name: "Eingabeordner" });
    expect(await within(input).findByText(String.raw`C:\Daten\unsortiert`)).toBeVisible();
    expect(await within(input).findByText(/2 passende Dateien/)).toBeVisible();
    const output = screen.getByRole("group", { name: "Ausgabeordner" });
    expect(within(output).getByText(String.raw`C:\Daten\sortiert`)).toBeVisible();
  });

  it("stops at a run that fails, keeps what is written and names the files not run", async () => {
    let posts = 0;
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/`, () => {
        posts += 1;
        return HttpResponse.json(
          { success: false, error: "insufficient_credits", detail: "Nicht genug Credits." },
          { status: 402 },
        );
      }),
    );
    const four = pdfs("a.pdf", "b.pdf", "c.pdf", "d.pdf");
    const { toolFolders, user } = await pickBoth(unsorted(four), sorted());
    await user.click(await screen.findByRole("button", { name: "In 2 Teilen ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(
      await within(summary).findByText("Es wurde nichts in „sortiert“ gespeichert."),
    ).toBeVisible();
    expect(within(summary).getByText("a.pdf: Nicht genug Credits.")).toBeVisible();
    expect(
      within(summary).getByText("d.pdf: nicht gesendet, weil ein früherer Lauf fehlgeschlagen ist"),
    ).toBeVisible();
    expect(posts).toBe(1);
    expect(toolFolders.written).toEqual([]);
  });

  it("keeps what the finished runs answered when a later one fails", async () => {
    let posts = 0;
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/`, () => {
        posts += 1;
        // The first one is the mock platform's to answer.
        if (posts === 1) return undefined;
        return HttpResponse.json(
          { success: false, error: "insufficient_credits", detail: "Nicht genug Credits." },
          { status: 402 },
        );
      }),
    );
    const four = pdfs("a.pdf", "b.pdf", "c.pdf", "d.pdf");
    const { user } = await pickBoth(unsorted(four), sorted());
    await user.click(await screen.findByRole("button", { name: "In 2 Teilen ausführen" }));

    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText("d.pdf: Nicht genug Credits.")).toBeVisible();
    const result = screen.getByRole("region", { name: "Ergebnis" });
    expect(within(result).getByText("3 Dateien umbenannt.")).toBeVisible();
    expect(within(result).getByRole("button", { name: "Kopieren" })).toBeVisible();
    expect(within(result).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reports a result file that cannot be loaded and still writes the others", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/files/file-1/`, () =>
        HttpResponse.json(
          { success: false, error: "file_not_found", detail: "Diese Datei gibt es nicht." },
          { status: 404 },
        ),
      ),
    );
    const { toolFolders, user } = await pickBoth(unsorted(), sorted());
    await screen.findByText(/2 passende Dateien/);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText("1 Datei in „sortiert“ gespeichert.")).toBeVisible();
    expect(
      within(summary).getByText(/Umbenannt – Meier\.pdf: konnte nicht geladen werden/),
    ).toBeVisible();
    expect(toolFolders.written.map((file) => file.fileName)).toEqual(["Umbenannt – Schmidt.pdf"]);
  });

  it("reports a file in the folder that cannot be read and runs the others", async () => {
    const input = { ...unsorted(), unreadable: ["Meier.pdf"] };
    const { toolFolders, user } = await pickBoth(input, sorted());
    await screen.findByText(/2 passende Dateien/);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    expect(await within(summary).findByText("1 Datei in „sortiert“ gespeichert.")).toBeVisible();
    expect(within(summary).getByText("Meier.pdf: konnte nicht gelesen werden")).toBeVisible();
    expect(toolFolders.written.map((file) => file.fileName)).toEqual(["Umbenannt – Schmidt.pdf"]);
  });

  it("writes the results of added files into the output folder too", async () => {
    const toolFolders = createFakeToolFolders({
      remembered: { "rename-literature-v1": { output: sorted() } },
    });
    const user = userEvent.setup();
    await renderApp({ path: PATH, toolFolders });
    await screen.findByText(String.raw`C:\Daten\sortiert`);
    const upload = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(upload).not.toBeNull();
    await user.upload(
      upload as HTMLInputElement,
      new File(["pdf"], "Einzeln.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await screen.findByText("1 Datei in „sortiert“ gespeichert.");
    expect(toolFolders.written.map((file) => file.fileName)).toEqual(["Umbenannt – Einzeln.pdf"]);
  });

  it("has no bare link: every action is a button and info and controls are on separate rows", async () => {
    const { user } = await pickBoth(unsorted(), sorted());
    await screen.findByText(/2 passende Dateien/);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const summary = await screen.findByRole("region", { name: "Ordner-Lauf" });
    await within(summary).findByText(/2 Dateien in/);
    const panel = screen.getByRole("group", { name: "Ganze Ordner verarbeiten" });
    for (const area of [panel, summary]) {
      expect(area.querySelector("a")).toBeNull();
      expect(within(area).queryAllByRole("link")).toEqual([]);
    }
    await waitFor(() => expect(within(summary).getAllByRole("button").length).toBeGreaterThan(0));
  });
});
