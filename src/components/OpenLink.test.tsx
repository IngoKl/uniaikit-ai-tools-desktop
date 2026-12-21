import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { type Services, ServicesProvider } from "@/app/services";
import { createI18n } from "@/i18n";
import type { BridgeError } from "@/platform/bridge";
import { LinkToaster, useOpenExternal } from "./OpenLink";

function Link() {
  const openLink = useOpenExternal();
  return (
    <button type="button" onClick={() => openLink("file:///c:/x.exe")}>
      Öffnen
    </button>
  );
}

async function renderLink(openExternal: () => Promise<void>) {
  const services = { bridge: { openExternal } } as unknown as Services;
  render(
    <I18nextProvider i18n={await createI18n()}>
      <ServicesProvider services={services}>
        <FluentProvider theme={webLightTheme}>
          <Link />
          <LinkToaster />
        </FluentProvider>
      </ServicesProvider>
    </I18nextProvider>,
  );
}

describe("useOpenExternal", () => {
  it("opens the link and shows nothing", async () => {
    const openExternal = vi.fn(async () => {});
    await renderLink(openExternal);

    await userEvent.setup().click(screen.getByRole("button", { name: "Öffnen" }));

    expect(openExternal).toHaveBeenCalledWith("file:///c:/x.exe");
    expect(screen.queryByText(/lässt sich nicht öffnen|ließ sich nicht öffnen/)).toBeNull();
  });

  it("says so when the core refuses the link", async () => {
    const refused: BridgeError = { code: "invalid_argument", message: "only http" };
    await renderLink(() => Promise.reject(refused));

    await userEvent.setup().click(screen.getByRole("button", { name: "Öffnen" }));

    expect(await screen.findByText(/Die App öffnet nur Webadressen/)).toBeVisible();
  });

  it("says so when opening fails for another reason", async () => {
    await renderLink(() => Promise.reject(new Error("no browser")));

    await userEvent.setup().click(screen.getByRole("button", { name: "Öffnen" }));

    expect(
      await screen.findByText("Der Link ließ sich nicht öffnen. Versuche es noch einmal."),
    ).toBeVisible();
  });
});
