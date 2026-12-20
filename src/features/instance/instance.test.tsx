import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { mockServer, renderApp, renderInstanceSetup } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const DEMO = "https://demo.uniaikit.de";

const findDialog = async (title: string) => {
  let found: HTMLElement | undefined;
  await waitFor(() => {
    found = screen
      .getAllByRole("dialog", { hidden: true })
      .find((dialog) => dialog.textContent?.startsWith(title));
    expect(found).toBeDefined();
  });
  return found as HTMLElement;
};

function demoAnswers(overrides: Partial<typeof clientConfig> = {}) {
  mockServer.use(
    http.get(`${DEMO}/api/v1/client/config/`, () =>
      HttpResponse.json({ ...clientConfig, platform_name: "UniAiKit Demo", ...overrides }),
    ),
  );
}

describe("choosing an instance at first start", () => {
  it("checks a suggested instance and connects to it", async () => {
    const user = userEvent.setup();
    demoAnswers();
    const { restart, storage } = await renderInstanceSetup();

    expect(screen.getByRole("heading", { name: "Willkommen bei UniAiKit" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "demo.uniaikit.de" }));

    const found = await screen.findByRole("region", { name: "Gefunden: UniAiKit Demo" });
    expect(within(found).getByText("demo.uniaikit.de")).toBeVisible();
    await user.click(within(found).getByRole("button", { name: "Verbinden" }));

    expect(restart).toHaveBeenCalledOnce();
    expect(storage.getItem("uniaikit.mock.instance")).toBe(DEMO);
  });

  it("accepts a typed host without https://", async () => {
    const user = userEvent.setup();
    demoAnswers();
    await renderInstanceSetup();

    await user.type(
      screen.getByRole("textbox", { name: /Adresse deiner UniAiKit/ }),
      "demo.uniaikit.de",
    );
    await user.click(screen.getByRole("button", { name: "Prüfen" }));

    expect(await screen.findByRole("region", { name: "Gefunden: UniAiKit Demo" })).toBeVisible();
  });

  it("refuses plain http to another computer without asking it", async () => {
    const user = userEvent.setup();
    await renderInstanceSetup();

    await user.type(screen.getByRole("textbox", { name: /Adresse/ }), "http://kit.example.org");
    await user.click(screen.getByRole("button", { name: "Prüfen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("muss mit https:// beginnen");
  });

  it("says so when no UniAiKit answers", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get("https://example.org/api/v1/client/config/", () =>
        HttpResponse.text("<html>Not found</html>", { status: 404 }),
      ),
    );
    await renderInstanceSetup();

    await user.type(screen.getByRole("textbox", { name: /Adresse/ }), "example.org");
    await user.click(screen.getByRole("button", { name: "Prüfen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("keine UniAiKit");
  });

  it("says so when the address cannot be reached", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get("https://offline.example.org/api/v1/client/config/", () => HttpResponse.error()),
    );
    await renderInstanceSetup();

    await user.type(screen.getByRole("textbox", { name: /Adresse/ }), "offline.example.org");
    await user.click(screen.getByRole("button", { name: "Prüfen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("nicht erreichbar");
  });

  it("does not connect to an instance that has the desktop app switched off", async () => {
    const user = userEvent.setup();
    demoAnswers({ features: { ...clientConfig.features, desktop_enabled: false } });
    const { restart } = await renderInstanceSetup();

    await user.click(screen.getByRole("button", { name: "demo.uniaikit.de" }));

    const found = await screen.findByRole("region", { name: "Gefunden: UniAiKit Demo" });
    expect(within(found).getByText(/erlaubt die Desktop-App noch nicht/)).toBeVisible();
    expect(within(found).queryByRole("button", { name: "Verbinden" })).not.toBeInTheDocument();
    expect(restart).not.toHaveBeenCalled();
  });
});

describe("switching instance", () => {
  it("shows the current instance in settings and switches after signing out", async () => {
    const user = userEvent.setup();
    demoAnswers();
    const { restart, storage } = await renderApp({ path: "/settings" });

    const section = await screen.findByRole("region", { name: "Instanz" });
    expect(within(section).getByText("UniAiKit (Mock) · platform.mock")).toBeVisible();
    await user.click(within(section).getByRole("button", { name: "Instanz wechseln" }));

    // Under jsdom, Fluent's focus trap (tabster) now and then marks the open
    // dialog aria-hidden when the machine is busy (see nib.test.tsx); its
    // name is then not computed. So these queries include hidden elements and
    // find the dialog by its title text, as the nib and inbox tests do.
    const dialog = await findDialog("Instanz wechseln");
    await user.type(
      within(dialog).getByRole("textbox", { name: /Adresse/, hidden: true }),
      "demo.uniaikit.de",
    );
    await user.click(within(dialog).getByRole("button", { name: "Prüfen", hidden: true }));
    expect(
      await within(dialog).findByText(
        "Du wirst bei UniAiKit (Mock) abgemeldet und die App startet neu.",
      ),
    ).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Verbinden", hidden: true }));

    expect(restart).toHaveBeenCalledOnce();
    expect(storage.getItem("uniaikit.mock.instance")).toBe(DEMO);
    expect(storage.getItem("uniaikit.mock.session")).toBeNull();
  });

  it("offers switching on the sign-in screen", async () => {
    const user = userEvent.setup();
    await renderApp({ signedIn: false });

    expect(await screen.findByText("Instanz: platform.mock")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Instanz wechseln" }));

    expect(await findDialog("Instanz wechseln")).toBeVisible();
  });
});
