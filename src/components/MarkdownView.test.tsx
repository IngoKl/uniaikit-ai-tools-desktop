import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { type Services, ServicesProvider } from "@/app/services";
import { createI18n } from "@/i18n";
import { MarkdownView } from "./MarkdownView";

async function renderMarkdown(markdown: string) {
  const openExternal = vi.fn(async () => {});
  const services = { bridge: { openExternal } } as unknown as Services;
  render(
    <I18nextProvider i18n={await createI18n()}>
      <ServicesProvider services={services}>
        <FluentProvider theme={webLightTheme}>
          <MarkdownView markdown={markdown} />
        </FluentProvider>
      </ServicesProvider>
    </I18nextProvider>,
  );
  return { openExternal, link: screen.getByRole("link") };
}

describe("a link in model text", () => {
  it("shows where it leads before it is opened", async () => {
    const href = "https://attacker.example/?d=aus%20dem%20Chat";
    const { openExternal, link } = await renderMarkdown(`[Quelle **öffnen**](${href})`);

    expect(link).toHaveAccessibleName("Quelle öffnen (attacker.example)");
    expect(link).toHaveAttribute("title", href);
    expect(openExternal).not.toHaveBeenCalled();

    await userEvent.setup().click(link);
    expect(openExternal).toHaveBeenCalledWith(href);
  });

  it.each([
    ["another host", "https://uni.example", "https://attacker.example/", "attacker.example"],
    [
      "the host as a user name",
      "https://uni.example",
      "https://uni.example@attacker.example/",
      "attacker.example",
    ],
    ["a look-alike letter", "uni.ex\u0430mple", "https://uni.ex\u0430mple/", "uni.xn--exmple-4nf"],
    [
      "a mail address",
      "Sprechstunde",
      "mailto:lehre@uni.example?subject=Hallo",
      "lehre@uni.example",
    ],
  ])("names the real address behind %s", async (_case, text, href, shown) => {
    const { link } = await renderMarkdown(`[${text}](${href})`);
    expect(link.querySelector("bdi")?.textContent).toContain(shown);
  });

  it.each([
    ["https://uni.example/seite?x=1", "https://uni.example/seite?x=1"],
    ["www.uni.example", "www.uni.example"],
    ["lehre@uni.example", "lehre@uni.example"],
    ["[Uni.Example](https://uni.example/seite)", "Uni.Example"],
  ])("adds nothing to a text that is the address: %s", async (markdown, name) => {
    const { link } = await renderMarkdown(markdown);
    expect(link).toHaveAccessibleName(name);
  });
});
