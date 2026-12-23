import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/errors";
import { queryKeys } from "@/app/queryClient";
import { me } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { downloadUrlOf } from "./AccessRefusedView";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => mockServer.close());

const ME = `${MOCK_PLATFORM_URL}/api/v1/me/`;

function refuseMe(status: number, body: Record<string, unknown>) {
  mockServer.use(
    http.get(ME, () => HttpResponse.json({ success: false, ...body }, { status }), { once: true }),
  );
}

describe("AuthGate refusals", () => {
  it("explains a refused account and lets the person retry or switch accounts", async () => {
    const user = userEvent.setup();
    refuseMe(403, {
      error: "desktop_not_allowed",
      detail: "Für dein Konto ist die Desktop-App nicht freigeschaltet.",
    });
    await renderApp();

    expect(
      await screen.findByRole("heading", { name: "Kein Zugang mit der Desktop-App" }),
    ).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Für dein Konto ist die Desktop-App nicht freigeschaltet.",
    );

    // The operator switched it on meanwhile; the next try gets through.
    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText(`Hallo ${me.user.display_name}`)).toBeVisible();
  });

  it("signs out so another account can sign in", async () => {
    const user = userEvent.setup();
    refuseMe(403, { error: "account_deactivated", detail: "" });
    await renderApp();

    expect(await screen.findByRole("alert")).toHaveTextContent("Dein Konto ist deaktiviert.");
    await user.click(screen.getByRole("button", { name: "Mit anderem Konto anmelden" }));

    expect(await screen.findByRole("button", { name: "Im Browser anmelden" })).toBeVisible();
  });

  it("asks for an update and opens the server's download address", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    refuseMe(426, {
      error: "client_outdated",
      detail: "",
      min_client_version: "9.0.0",
      download_url: "https://platform.mock/desktop/download/",
    });
    await renderApp();

    expect(
      await screen.findByRole("heading", { name: "Bitte aktualisiere die App" }),
    ).toBeVisible();
    expect(screen.getByText(/Nötig ist mindestens Version 9\.0\.0/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Erneut versuchen" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Neue Version herunterladen" }));
    expect(open).toHaveBeenCalledWith(
      "https://platform.mock/desktop/download/",
      "_blank",
      "noopener,noreferrer",
    );
  });
});

/** `/me` as the test sets it: whom the platform sees, or how it fails. */
function platformSees() {
  const now: { user: typeof me.user; failure: { status: number; error: string } | null } = {
    user: me.user,
    failure: null,
  };
  mockServer.use(
    http.get(ME, () =>
      now.failure === null
        ? HttpResponse.json({ ...me, user: now.user })
        : HttpResponse.json(
            { success: false, error: now.failure.error, detail: "" },
            { status: now.failure.status },
          ),
    ),
  );
  return now;
}

type RenderedApp = Awaited<ReturnType<typeof renderApp>>;

/** The window comes to the front: `/me` is asked for again, here with a failure. */
async function comeBackToAFailure({ queryClient }: RenderedApp) {
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() => expect(queryClient.getQueryState(queryKeys.me)?.status).toBe("error"));
  // The failure reaches the views with the next tick.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("AuthGate over open work", () => {
  const notepad = () => screen.findByRole("textbox", { name: "Text von Notizblock" });

  async function typeIntoTheNotepad(app: RenderedApp, text: string) {
    const user = userEvent.setup();
    await act(() => app.router.navigate({ to: "/editor" }));
    const field = await notepad();
    await user.type(field, text);
    return { user, field };
  }

  it("keeps the app when a later answer about the account fails", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { field } = await typeIntoTheNotepad(app, "Ein Entwurf");

    platform.failure = { status: 502, error: "server_error" };
    await comeBackToAFailure(app);

    expect(field).toBeVisible();
    expect(field).toHaveValue("Ein Entwurf");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the error with a retry while nothing was ever loaded", async () => {
    const user = userEvent.setup();
    const platform = platformSees();
    platform.failure = { status: 502, error: "server_error" };
    await renderApp();

    expect(await screen.findByRole("alert")).toHaveTextContent("Etwas ist schiefgegangen");
    platform.failure = null;
    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));

    expect(await screen.findByText(`Hallo ${me.user.display_name}`)).toBeVisible();
  });
});

describe("Sign-in errors", () => {
  it("words a failing credential store instead of a generic error", async () => {
    const user = userEvent.setup();
    const result = await renderApp({ signedIn: false });
    vi.spyOn(result.services.bridge.auth, "signIn").mockRejectedValue({
      code: "credential_store_error",
      message: "Credential Manager refused the write",
    });
    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Deine Anmeldung lässt sich auf diesem PC nicht sicher speichern oder lesen.",
    );
  });
});

describe("Sign-out errors", () => {
  it("signs out and says why when the credential store cannot delete the sign-in", async () => {
    const user = userEvent.setup();
    const result = await renderApp({ path: "/settings" });
    // The core forgot the grant and revoked it, then the delete failed.
    vi.spyOn(result.services.bridge.auth, "signOut").mockRejectedValue({
      code: "credential_store_error",
      message: "Credential Manager refused the delete",
    });
    await user.click(await screen.findByRole("button", { name: "Abmelden" }));

    expect(await screen.findByRole("button", { name: "Im Browser anmelden" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Deine Anmeldung lässt sich auf diesem PC nicht sicher speichern oder lesen.",
    );
  });
});

describe("downloadUrlOf", () => {
  const outdated = (download_url: unknown) =>
    new ApiError({
      status: 426,
      code: "client_outdated",
      detail: "",
      extra: { min_client_version: "9.0.0", download_url },
    });

  it("keeps only web addresses", () => {
    expect(downloadUrlOf(outdated("https://example.org/app.exe"))).toBe(
      "https://example.org/app.exe",
    );
    expect(downloadUrlOf(outdated(null))).toBeNull();
    expect(downloadUrlOf(outdated("file:///C:/evil.exe"))).toBeNull();
    expect(downloadUrlOf(outdated("javascript:alert(1)"))).toBeNull();
    expect(downloadUrlOf(outdated("not a url"))).toBeNull();
  });
});
