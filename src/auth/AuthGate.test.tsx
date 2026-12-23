import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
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
    // Nothing was open yet.
    expect(screen.queryByRole("button", { name: "Zurück zur App" })).toBeNull();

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
  const now: {
    user: typeof me.user;
    failure: { status: number; error: string } | "offline" | null;
  } = { user: me.user, failure: null };
  mockServer.use(
    http.get(ME, () => {
      if (now.failure === null) return HttpResponse.json({ ...me, user: now.user });
      if (now.failure === "offline") return HttpResponse.error();
      const { status, error } = now.failure;
      return HttpResponse.json({ success: false, error, detail: "" }, { status });
    }),
  );
  return now;
}

type RenderedApp = Awaited<ReturnType<typeof renderApp>>;

/** The window comes to the front: `/me` is asked for again, and the platform answers or fails. */
async function comeBack({ queryClient }: RenderedApp) {
  const answers = () => {
    const state = queryClient.getQueryState(queryKeys.me);
    return (state?.dataUpdateCount ?? 0) + (state?.errorUpdateCount ?? 0);
  };
  const before = answers();
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() => expect(answers()).toBeGreaterThan(before));
  // The answer reaches the views with the next tick.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

const KIM: typeof me.user = { ...me.user, id: "u2", display_name: "Kim" };

describe("AuthGate over open work", () => {
  const notepad = () => screen.findByRole("textbox", { name: "Text von Notizblock" });
  const signInButton = () => screen.findByRole("button", { name: "Im Browser anmelden" });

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
    await comeBack(app);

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

  it("brings the same person back to their open work after an expired sign-in", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { user, field } = await typeIntoTheNotepad(app, "Ein Entwurf");

    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    expect(await signInButton()).toBeVisible();
    expect(screen.getByText(/Deine Anmeldung ist abgelaufen/)).toBeVisible();
    expect(field).not.toBeVisible();

    platform.failure = null;
    await user.click(await signInButton());

    await waitFor(() => expect(field).toBeVisible());
    expect(field).toHaveValue("Ein Entwurf");
    expect(field).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Im Browser anmelden" })).toBeNull();
  });

  it("asks again for what is on screen once the same person is back", async () => {
    const user = userEvent.setup();
    const platform = platformSees();
    const app = await renderApp({ path: "/chats" });
    expect(await screen.findByText("Gliederung Projektbericht")).toBeVisible();
    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    // The chats were deleted on the web meanwhile.
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/conversations/`, () =>
        HttpResponse.json({
          success: true,
          total: 0,
          count: 0,
          limit: 20,
          offset: 0,
          conversations: [],
        }),
      ),
    );
    platform.failure = null;
    await user.click(await signInButton());

    expect(await screen.findByText(/Noch keine Chats/)).toBeVisible();
    expect(screen.queryByText("Gliederung Projektbericht")).toBeNull();
  });

  it("starts afresh when another account signs in after an expired sign-in", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { user, field } = await typeIntoTheNotepad(app, "Ein Entwurf");
    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    platform.failure = null;
    platform.user = KIM;
    await user.click(await signInButton());

    expect(await screen.findByText("Hallo Kim")).toBeVisible();
    expect(field).not.toBeInTheDocument();
    await act(() => app.router.navigate({ to: "/editor" }));
    expect(await notepad()).toHaveValue("");
  });

  it("shows another account nothing that was loaded for the person before", async () => {
    const user = userEvent.setup();
    const platform = platformSees();
    const app = await renderApp({ path: "/chats" });
    expect(await screen.findByText("Gliederung Projektbericht")).toBeVisible();
    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    // Kim's own chats do not arrive while the test looks.
    mockServer.use(http.get(`${MOCK_PLATFORM_URL}/api/v1/conversations/`, () => delay("infinite")));
    platform.failure = null;
    platform.user = KIM;
    await user.click(await signInButton());
    expect(await screen.findByText("Hallo Kim")).toBeVisible();
    await act(() => app.router.navigate({ to: "/chats" }));

    expect(await screen.findByRole("searchbox", { name: "Chats durchsuchen" })).toBeVisible();
    expect(screen.queryByText("Gliederung Projektbericht")).toBeNull();
  });

  it("shows nobody's work while it is unknown who signed in", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { user, field } = await typeIntoTheNotepad(app, "Ein Entwurf");
    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    platform.failure = { status: 502, error: "server_error" };
    await user.click(await signInButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("Etwas ist schiefgegangen");
    expect(field).not.toBeVisible();

    platform.failure = null;
    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() => expect(field).toBeVisible());
    expect(field).toHaveValue("Ein Entwurf");
  });

  it("keeps the open work behind a refusal that a retry lifts", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { user, field } = await typeIntoTheNotepad(app, "Ein Entwurf");

    platform.failure = { status: 403, error: "desktop_not_allowed" };
    await comeBack(app);
    expect(
      await screen.findByRole("heading", { name: "Kein Zugang mit der Desktop-App" }),
    ).toBeVisible();
    expect(field).not.toBeVisible();

    platform.failure = null;
    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() => expect(field).toBeVisible());
    expect(field).toHaveValue("Ein Entwurf");
  });

  it("lets the person save their open work before they update the app", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { user, field } = await typeIntoTheNotepad(app, "Ein Entwurf");
    platform.failure = { status: 426, error: "client_outdated" };
    await comeBack(app);
    expect(
      await screen.findByRole("heading", { name: "Bitte aktualisiere die App" }),
    ).toBeVisible();
    expect(field).not.toBeVisible();

    await user.click(screen.getByRole("button", { name: "Zurück zur App" }));
    expect(field).toBeVisible();
    expect(field).toHaveFocus();

    // The platform keeps saying no; that does not take the text away again.
    await comeBack(app);
    expect(field).toBeVisible();
    expect(field).toHaveValue("Ein Entwurf");

    // Let in meanwhile, the person hears about the next refusal.
    platform.failure = null;
    await comeBack(app);
    platform.failure = { status: 426, error: "client_outdated" };
    await comeBack(app);
    expect(field).not.toBeVisible();
  });

  it("offers a refused account no way to the work of the person before", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { user, field } = await typeIntoTheNotepad(app, "Ein Entwurf");
    const refused = { status: 403, error: "desktop_not_allowed" };
    platform.failure = refused;
    await comeBack(app);
    await user.click(screen.getByRole("button", { name: "Zurück zur App" }));
    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    platform.failure = refused;
    await user.click(await signInButton());

    expect(
      await screen.findByRole("heading", { name: "Kein Zugang mit der Desktop-App" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Zurück zur App" })).toBeNull();
    expect(field).not.toBeVisible();
  });

  it("does not bring the app back when the connection goes after the sign-in expired", async () => {
    const platform = platformSees();
    const app = await renderApp();
    const { field } = await typeIntoTheNotepad(app, "Ein Entwurf");
    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    platform.failure = "offline";
    await comeBack(app);

    expect(await signInButton()).toBeVisible();
    expect(field).not.toBeVisible();
  });

  it("rates no flashcard behind the sign-in page", async () => {
    const user = userEvent.setup();
    const platform = platformSees();
    const app = await renderApp({ path: "/karteikarten" });
    await user.click(await screen.findByRole("button", { name: "Heute lernen" }));
    await screen.findByRole("region", { name: /^Karte 1 von/ });
    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);
    expect(await signInButton()).toBeVisible();

    await user.keyboard(" ");

    platform.failure = null;
    await user.click(await signInButton());
    await waitFor(() => expect(screen.getByRole("region", { name: /^Karte 1 von/ })).toBeVisible());
    expect(screen.queryByRole("group", { name: "Wie gut wusstest du es?" })).toBeNull();
  });

  it("puts the sign-in in front of an open dialog", async () => {
    const user = userEvent.setup();
    const platform = platformSees();
    const app = await renderApp({ path: "/settings" });
    await user.click(await screen.findByRole("button", { name: "Instanz wechseln" }));
    // Under jsdom, Fluent's focus trap now and then leaves an open dialog marked aria-hidden.
    const address = await screen.findByRole("textbox", {
      name: "Adresse deiner UniAiKit",
      hidden: true,
    });
    await user.type(address, "demo.uniaikit.de");

    platform.failure = { status: 401, error: "unauthorized" };
    await comeBack(app);

    expect(await signInButton()).toBeVisible();
    expect(screen.getByRole("heading", { name: "Willkommen bei UniAiKit" })).toHaveFocus();
    expect(address).not.toBeVisible();

    platform.failure = null;
    await user.click(await signInButton());
    await waitFor(() => expect(address).toBeVisible());
    expect(address).toHaveValue("demo.uniaikit.de");
  });
});

describe("Sign-in", () => {
  it.each([
    [
      "credential_store_error",
      "Deine Anmeldung lässt sich auf diesem PC nicht sicher speichern oder lesen. Starte die App neu und melde dich erneut an.",
    ],
    ["network_error", "Keine Verbindung zu UniAiKit. Prüfe deine Internetverbindung."],
    [
      "sign_in_timed_out",
      "Die Anmeldung wurde nicht rechtzeitig abgeschlossen. Starte sie noch einmal.",
    ],
    [
      "sign_in_declined",
      "Du hast die Anmeldung im Browser abgelehnt. Starte sie noch einmal, wenn du UniAiKit auf diesem PC nutzen möchtest.",
    ],
    [
      "browser_unavailable",
      "Dein Browser ließ sich nicht öffnen. Lege in den Windows-Einstellungen einen Standardbrowser fest und starte die Anmeldung noch einmal.",
    ],
    ["sign_in_failed", "Die Anmeldung hat nicht geklappt. Starte sie noch einmal."],
    ["internal_error", "Die Anmeldung hat nicht geklappt. Starte sie noch einmal."],
  ])("says what happened and what to do after %s", async (code, sentence) => {
    const user = userEvent.setup();
    const { services } = await renderApp({ signedIn: false });
    vi.spyOn(services.bridge.auth, "signIn").mockRejectedValue({ code, message: "for the log" });
    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    expect(screen.getByRole("button", { name: "Im Browser anmelden" })).toBeEnabled();
  });

  it("stops waiting for the browser when the person cancels", async () => {
    const user = userEvent.setup();
    const { services, queryClient } = await renderApp({ signedIn: false });
    const { auth } = services.bridge;
    let endWait: (error: unknown) => void = () => {};
    vi.spyOn(auth, "signIn").mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        endWait = reject;
      }),
    );
    // As the core does: the wait ends, and with it the sign-in.
    vi.spyOn(auth, "cancelSignIn").mockImplementation(async () =>
      endWait({ code: "sign_in_canceled", message: "" }),
    );

    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));
    expect(await screen.findByText("Warte auf die Anmeldung im Browser …")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    const signIn = await screen.findByRole("button", { name: "Im Browser anmelden" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(queryClient.getQueryData(queryKeys.session)).toBe(false);
    await user.click(signIn);
    expect(await screen.findByText(`Hallo ${me.user.display_name}`)).toBeVisible();
  });

  it("keeps waiting when the person comes back to a sign-in that expired before the start", async () => {
    const user = userEvent.setup();
    const platform = platformSees();
    platform.failure = { status: 401, error: "unauthorized" };
    const { services } = await renderApp();
    vi.spyOn(services.bridge.auth, "signIn").mockReturnValueOnce(new Promise(() => {}));
    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));
    const cancel = await screen.findByRole("button", { name: "Abbrechen" });

    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(cancel).toBeVisible();
  });

  it("says why when the stored sign-in cannot be read", async () => {
    const { services, queryClient } = await renderApp({ signedIn: false });
    vi.spyOn(services.bridge.auth, "hasSession").mockRejectedValue({
      code: "credential_store_error",
      message: "Credential Manager refused the read",
    });
    await act(() => queryClient.resetQueries({ queryKey: queryKeys.session }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Deine Anmeldung lässt sich auf diesem PC nicht sicher speichern oder lesen.",
    );
    expect(screen.getByRole("button", { name: "Im Browser anmelden" })).toBeVisible();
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
