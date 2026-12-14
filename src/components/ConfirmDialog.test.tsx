import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { i18n } from "i18next";
import { useRef, useState } from "react";
import { I18nextProvider } from "react-i18next";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { ConfirmDialog } from "./ConfirmDialog";

let i18nInstance: i18n;

beforeAll(async () => {
  i18nInstance = await createI18n("de");
});

function Harness({ onConfirm, removeOpener }: { onConfirm: () => void; removeOpener?: boolean }) {
  const [open, setOpen] = useState(false);
  const [showOpener, setShowOpener] = useState(true);
  const fallback = useRef<HTMLHeadingElement>(null);
  return (
    <FluentProvider theme={webLightTheme}>
      <I18nextProvider i18n={i18nInstance}>
        <h2 ref={fallback} tabIndex={-1}>
          Liste
        </h2>
        {showOpener && (
          <button type="button" onClick={() => setOpen(true)}>
            Eintrag löschen
          </button>
        )}
        <ConfirmDialog
          open={open}
          title="Eintrag löschen?"
          text="Das lässt sich nicht rückgängig machen."
          confirmLabel="Löschen"
          returnFocusTo={() => fallback.current}
          onClose={() => setOpen(false)}
          onConfirm={() => {
            onConfirm();
            if (removeOpener) setShowOpener(false);
          }}
        />
      </I18nextProvider>
    </FluentProvider>
  );
}

describe("ConfirmDialog", () => {
  it("starts on Abbrechen, describes itself and returns focus to the opener", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    const opener = screen.getByRole("button", { name: "Eintrag löschen" });
    await user.click(opener);

    const dialog = await screen.findByRole("alertdialog", { name: "Eintrag löschen?" });
    expect(dialog).toHaveAccessibleDescription("Das lässt sich nicht rückgängig machen.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Abbrechen" })).toHaveFocus());

    await user.keyboard("{Escape}");
    await waitFor(() => expect(opener).toHaveFocus());
    expect(onConfirm).not.toHaveBeenCalled();

    await user.click(opener);
    await user.click(await screen.findByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("falls back to returnFocusTo when the confirmed action removed the opener", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} removeOpener />);
    await user.click(screen.getByRole("button", { name: "Eintrag löschen" }));
    await user.click(await screen.findByRole("button", { name: "Löschen" }));
    expect(onConfirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Liste" })).toHaveFocus());
  });
});
