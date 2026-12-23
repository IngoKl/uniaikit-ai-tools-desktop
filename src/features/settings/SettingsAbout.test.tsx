import { onlineManager } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterAll(() => mockServer.close());
afterEach(() => onlineManager.setOnline(true));

test("Über opens the license texts the installer carries", async () => {
  const { openNotices } = await renderApp({ path: "/settings" });
  await userEvent.click(await screen.findByRole("button", { name: "Lizenztexte öffnen" }));
  expect(openNotices).toHaveBeenCalledOnce();
});

test("the license texts open without a network", async () => {
  const { openNotices } = await renderApp({ path: "/settings" });
  const button = await screen.findByRole("button", { name: "Lizenztexte öffnen" });
  onlineManager.setOnline(false);
  await userEvent.click(button);
  expect(openNotices).toHaveBeenCalledOnce();
});
