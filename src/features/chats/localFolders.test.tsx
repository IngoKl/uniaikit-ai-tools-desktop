import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { mockServer, renderApp } from "@/test/renderApp";
import { activityLine, lineDiff } from "./localFolders";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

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
