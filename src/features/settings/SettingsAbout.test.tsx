import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, expect, test } from "vitest";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterAll(() => mockServer.close());

test("Über opens the license texts the installer carries", async () => {
  const { openNotices } = await renderApp({ path: "/settings" });
  await userEvent.click(await screen.findByRole("button", { name: "Lizenztexte öffnen" }));
  expect(openNotices).toHaveBeenCalledOnce();
});
