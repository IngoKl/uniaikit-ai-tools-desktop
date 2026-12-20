import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

/** A file the form can hold; its size is set without allocating it. */
function made(name: string, size = 10): File {
  const file = new File(["x"], name, { lastModified: 1 });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

const MB = 1024 * 1024;

describe("Refusing files at the drop (tool form)", () => {
  it("refuses a type the tool does not take, by name, and keeps it out of the list", async () => {
    await renderApp({ path: "/tools/summary-v1" });
    const zone = await screen.findByRole("group", {
      name: "Dateien hierher ziehen oder auswählen",
    });

    fireEvent.drop(zone, { dataTransfer: { files: [made("Notizen.exe")] } });

    // A live region: it is announced when it appears, without a move of the focus.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Notizen.exe: Dieser Dateityp wird nicht unterstützt.",
    );
    expect(screen.queryByRole("list", { name: "Dateien" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Notizen.exe entfernen" })).not.toBeInTheDocument();
  });

  it("refuses a file above the size the platform takes, with the limit", async () => {
    await renderApp({ path: "/tools/summary-v1" });
    const zone = await screen.findByRole("group", {
      name: "Dateien hierher ziehen oder auswählen",
    });

    // The mock platform takes 25 MB per file.
    fireEvent.drop(zone, { dataTransfer: { files: [made("Skript.pdf", 26 * MB)] } });

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /^Skript\.pdf ist größer als 25.MB\.$/,
    );
    expect(screen.queryByRole("list", { name: "Dateien" })).not.toBeInTheDocument();
  });

  it("takes the usable files of a drop and refuses the rest with their reasons", async () => {
    await renderApp({ path: "/tools/summary-v1" });
    const zone = await screen.findByRole("group", {
      name: "Dateien hierher ziehen oder auswählen",
    });

    // The summary tool takes one file: the second usable one does not fit.
    fireEvent.drop(zone, {
      dataTransfer: { files: [made("Bericht.pdf"), made("Bild.png"), made("Zweiter.pdf")] },
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Bild.png: Dieser Dateityp wird nicht unterstützt.");
    expect(alert).toHaveTextContent("Zweiter.pdf: Höchstens 1 Datei ist möglich.");
    const list = screen.getByRole("list", { name: "Dateien" });
    expect(within(list).getByText("Bericht.pdf")).toBeVisible();
    expect(within(list).queryByText("Zweiter.pdf")).not.toBeInTheDocument();
  });

  it("refuses a picked file the same way", async () => {
    const user = userEvent.setup({ applyAccept: false });
    await renderApp({ path: "/tools/summary-v1" });
    const input = await screen.findByLabelText("Dateien auswählen", { selector: "input" });

    await user.upload(input, made("Tabelle.xlsx"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Tabelle.xlsx: Dieser Dateityp wird nicht unterstützt.",
    );
  });

  it("clears the refusal when a usable file is taken", async () => {
    await renderApp({ path: "/tools/summary-v1" });
    const zone = await screen.findByRole("group", {
      name: "Dateien hierher ziehen oder auswählen",
    });
    fireEvent.drop(zone, { dataTransfer: { files: [made("Notizen.exe")] } });
    expect(await screen.findByRole("alert")).toBeVisible();

    fireEvent.drop(zone, { dataTransfer: { files: [made("Bericht.pdf")] } });

    expect(await screen.findByRole("list", { name: "Dateien" })).toHaveTextContent("Bericht.pdf");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not wait for the submit: a refused file never reaches „Ausführen“", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/tools/summary-v1" });
    const zone = await screen.findByRole("group", {
      name: "Dateien hierher ziehen oder auswählen",
    });
    fireEvent.drop(zone, { dataTransfer: { files: [made("Notizen.exe")] } });
    await screen.findByRole("alert");

    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    // The form asks for input; it does not report the file again.
    expect(await screen.findByText("Gib einen Text ein oder wähle eine Datei aus.")).toBeVisible();
    expect(screen.queryAllByText(/Notizen\.exe/)).toHaveLength(1);
  });
});
