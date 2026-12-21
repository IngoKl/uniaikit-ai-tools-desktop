import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

// jsdom has no object URLs; the view only needs an address to put into `src`.
beforeEach(() => {
  Object.assign(URL, { createObjectURL: () => "blob:mock/picture", revokeObjectURL: () => {} });
  return () => {
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
  };
});

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

describe("a tool that makes pictures", () => {
  it("shows the picture with the description as its text and saves it only when asked", async () => {
    const user = userEvent.setup();
    const { saveFile } = await renderApp({ path: "/tools/imagegenerator-v1" });

    await user.type(
      await screen.findByRole("textbox", { name: "Text" }),
      "Ein Fuchs im Herbstwald",
    );
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    const result = await screen.findByRole("region", { name: "Ergebnis" });
    const picture = await within(result).findByRole("img", { name: "Ein Fuchs im Herbstwald" });
    expect(picture).toHaveAttribute("src", "blob:mock/picture");
    // A picture is not text: nothing to copy, and no Markdown file to write.
    expect(within(result).queryByRole("button", { name: "Kopieren" })).not.toBeInTheDocument();
    expect(await within(result).findByText("2 Credits verbraucht")).toBeVisible();
    expect(saveFile).not.toHaveBeenCalled();

    await user.click(within(result).getByRole("button", { name: "Als Datei speichern" }));
    expect(await within(result).findByText("Gespeichert als Bild.png")).toBeVisible();
    expect(saveFile).toHaveBeenCalledOnce();
    const [name, bytes] = saveFile.mock.calls[0] ?? [];
    expect(name).toBe("Bild.png");
    expect([...(bytes as Uint8Array).slice(0, 4)]).toEqual(PNG_SIGNATURE);
    expect(result.querySelector("a")).toBeNull();
  });

  it("offers the picture's own format in the save dialog", async () => {
    const user = userEvent.setup();
    let offered: string[] = [];
    await renderApp({
      path: "/tools/imagegenerator-v1",
      chooseSaveFormat: (formats) => {
        offered = formats.map((format) => `${format.extension}:${format.label}`);
        return formats[0] ?? null;
      },
    });
    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Ein Fuchs");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await user.click(await screen.findByRole("button", { name: "Als Datei speichern" }));
    await screen.findByText("Gespeichert als Bild.png");
    expect(offered).toEqual(["png:PNG-Bild"]);
  });

  it("says so when the picture cannot be loaded, and writes nothing", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/files/:fileId/`, () =>
        HttpResponse.json(
          { success: false, error: "file_not_found", detail: "Diese Datei gibt es nicht." },
          { status: 404 },
        ),
      ),
    );
    const { saveFile } = await renderApp({ path: "/tools/imagegenerator-v1" });
    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Ein Fuchs");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    const result = await screen.findByRole("region", { name: "Ergebnis" });
    expect(await within(result).findByText("Das Bild konnte nicht geladen werden.")).toBeVisible();
    await user.click(within(result).getByRole("button", { name: "Als Datei speichern" }));
    expect(await within(result).findByText("Diese Datei gibt es nicht.")).toBeVisible();
    await waitFor(() => expect(saveFile).not.toHaveBeenCalled());
  });
});

describe("an agentic tool", () => {
  it("is in the catalog and runs like any other tool, its result copyable and savable", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/tools" });
    expect(await screen.findByRole("link", { name: /Websuche/ })).toBeVisible();

    await user.click(screen.getByRole("link", { name: /Websuche/ }));
    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Neues zu Open Access");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    const result = await screen.findByRole("region", { name: "Ergebnis" });
    expect(await within(result).findByRole("button", { name: "Kopieren" })).toBeVisible();
    expect(within(result).getByRole("button", { name: "Als Datei speichern" })).toBeVisible();
    expect(within(result).queryByRole("img")).not.toBeInTheDocument();
  });
});
