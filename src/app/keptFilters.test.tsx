/** A list is found again as the person left it: its search and filter outlast a look at another view. */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

type Router = Awaited<ReturnType<typeof renderApp>>["router"];

/** Off to another view and back to `to`. */
async function lookElsewhere(router: Router, to: "/tools" | "/inbox") {
  await act(() => router.navigate({ to: "/history" }));
  await screen.findByRole("heading", { name: "Verlauf", level: 1 });
  await act(() => router.navigate({ to }));
}

describe("a list's search and filter", () => {
  it("stay in the tools list", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/tools" });
    await user.type(await screen.findByRole("searchbox"), "text");
    const pills = screen.getByRole("group", { name: "Nach Kategorie filtern" });
    const pill = within(pills).getAllByRole("button")[1];
    const name = pill?.textContent ?? "";
    if (pill) await user.click(pill);

    await lookElsewhere(router, "/tools");

    expect(await screen.findByRole("searchbox")).toHaveValue("text");
    expect(screen.getByRole("button", { name, pressed: true })).toBeVisible();
  });

  it("stay in the inbox, also after opening a message", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/inbox" });
    await user.click(await screen.findByRole("button", { name: "Nur ungelesene" }));
    await user.click(
      await screen.findByRole("button", { name: /^Wartung am Samstag, .+, ungelesen$/ }),
    );
    await waitFor(() => expect(router.state.location.search).toHaveProperty("m"));

    await lookElsewhere(router, "/inbox");

    expect(
      await screen.findByRole("button", { name: "Nur ungelesene", pressed: true }),
    ).toBeVisible();
  });

  it("start anew in a new session", async () => {
    await renderApp({ path: "/tools" });

    expect(await screen.findByRole("searchbox")).toHaveValue("");
  });
});
