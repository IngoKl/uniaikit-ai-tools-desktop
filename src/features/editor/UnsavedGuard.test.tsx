import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { queryKeys } from "@/app/queryClient";
import { clientConfig, me } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import type { createFakeDocuments } from "@/platform/fakeDocuments";
import { createFakeUpdates } from "@/platform/fakeUpdates";
import { mockServer, type RenderAppOptions, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const base = MOCK_PLATFORM_URL;
const FOLDER_FILE = `${base}/api/v1/folders/:folderId/files/`;
const ME = `${base}/api/v1/me/`;
const SIGN_OUT = "Vor dem Abmelden speichern?";

type User = ReturnType<typeof userEvent.setup>;
type App = Awaited<ReturnType<typeof renderApp>>;

const field = (title: string) => screen.findByRole("textbox", { name: `Text von ${title}` });
const write = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

/** The editor with „Mein Entwurf“ in the Notizblock. */
async function withDraft(options: RenderAppOptions = {}) {
  const user = userEvent.setup();
  const app = await renderApp({ path: "/editor", ...options });
  write(await field("Notizblock"), "Mein Entwurf");
  const { disk } = app.services.bridge.documents as ReturnType<typeof createFakeDocuments>;
  return { ...app, user, disk };
}

/** Opens „Projektskizze.md“ from this PC and changes it. */
async function changeFile(user: User) {
  await user.click(screen.getByRole("button", { name: "Öffnen" }));
  await user.click(await screen.findByRole("menuitem", { name: "Datei auf diesem PC …" }));
  write(await field("Projektskizze.md"), "Geändert.");
}

async function goTo({ router }: App, to: "/editor" | "/settings") {
  await act(() => router.navigate({ to }));
}

const accountButton = () => screen.getByRole("button", { name: new RegExp(me.user.display_name) });

async function signOutFromMenu(user: User) {
  await user.click(accountButton());
  await user.click(await screen.findByRole("menuitem", { name: "Abmelden" }));
}

/** The open question, found by its title and with hidden elements (see instance.test.tsx). */
async function question(title: string) {
  const dialog = (await screen.findByText(title)).closest<HTMLElement>("[role='alertdialog']");
  if (dialog === null) throw new Error(`„${title}“ is not asked in a dialog`);
  const asked = within(dialog);
  return {
    ...asked,
    names: () =>
      asked.getAllByRole("listitem", { hidden: true }).map((item) => item.firstChild?.textContent),
    answer: (user: User, name: "Speichern" | "Nicht speichern" | "Abbrechen") =>
      user.click(asked.getByRole("button", { name, hidden: true })),
  };
}

const noQuestion = () =>
  waitFor(() =>
    expect(screen.queryByRole("alertdialog", { hidden: true })).not.toBeInTheDocument(),
  );

/** The platform no longer takes the sign-in, or refuses the account. */
async function refuse({ queryClient }: App, status: 401 | 403) {
  mockServer.use(
    http.get(ME, () =>
      HttpResponse.json(
        { success: false, error: status === 401 ? "unauthorized" : "desktop_not_allowed" },
        { status },
      ),
    ),
  );
  await act(() => queryClient.invalidateQueries({ queryKey: queryKeys.me }));
}

describe("signing out with unsaved text", () => {
  it("names the documents, and staying changes nothing", async () => {
    const { user } = await withDraft();
    await changeFile(user);
    await signOutFromMenu(user);
    const asked = await question(SIGN_OUT);
    expect(asked.names()).toEqual(["Notizblock", "Projektskizze.md"]);
    expect(asked.getByText("Mein Entwurf")).toBeInTheDocument();

    await asked.answer(user, "Abbrechen");
    await noQuestion();
    // The menu is closed by now, so focus is back on its button.
    await waitFor(() => expect(accountButton()).toHaveFocus());
    expect(await field("Projektskizze.md")).toHaveValue("Geändert.");
    await user.click(screen.getByRole("tab", { name: "Notizblock" }));
    expect(await field("Notizblock")).toHaveValue("Mein Entwurf");
  });

  it("forgets what the person did not want to save", async () => {
    const app = await withDraft();
    const { user, disk } = app;
    await changeFile(user);
    await signOutFromMenu(user);
    await (await question(SIGN_OUT)).answer(user, "Nicht speichern");
    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));
    await waitFor(() => expect(accountButton()).toBeVisible());
    await goTo(app, "/editor");

    expect(await field("Notizblock")).toHaveValue("");
    expect(screen.queryByRole("tab", { name: /Projektskizze/ })).not.toBeInTheDocument();
    expect([...disk.files.values()]).not.toContain("Geändert.");
  });

  it("goes on once everything is saved", async () => {
    const { user, disk } = await withDraft();
    await changeFile(user);
    await signOutFromMenu(user);
    await (await question(SIGN_OUT)).answer(user, "Speichern");
    expect(await screen.findByRole("button", { name: "Im Browser anmelden" })).toBeVisible();
    expect(disk.files.get("Notizen.md")).toBe("Mein Entwurf");
    expect(disk.files.get("Projektskizze.md")).toBe("Geändert.");
  });

  it("stays when a file cannot be saved, and says why", async () => {
    const { user, disk } = await withDraft();
    await changeFile(user);
    disk.writeExternally("Projektskizze.md", "Von woanders.");
    await signOutFromMenu(user);
    const asked = await question(SIGN_OUT);
    await asked.answer(user, "Speichern");
    expect(await asked.findByRole("alert", { hidden: true })).toHaveTextContent(
      "Die Datei wurde inzwischen geändert.",
    );
    expect(asked.names()).toEqual(["Projektskizze.md"]);
    expect(disk.files.get("Projektskizze.md")).toBe("Von woanders.");

    // The document in question is in front then, where the person can decide.
    await asked.answer(user, "Abbrechen");
    await noQuestion();
    expect(await field("Projektskizze.md")).toHaveValue("Geändert.");
    expect(screen.getByRole("button", { name: "Trotzdem speichern" })).toBeInTheDocument();
  });

  it("stays when the person picks no place for the Notizblock", async () => {
    const { user, services } = await withDraft();
    vi.spyOn(services.bridge.documents, "saveAs").mockResolvedValue(null);
    await signOutFromMenu(user);
    const asked = await question(SIGN_OUT);
    await asked.answer(user, "Speichern");
    await waitFor(() =>
      expect(asked.getByRole("button", { name: "Speichern", hidden: true })).toBeEnabled(),
    );
    expect(asked.names()).toEqual(["Notizblock"]);
  });

  it("waits for a save that is running instead of overtaking it", async () => {
    const { user } = await withDraft();
    write(await field("Notizblock"), "");
    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Aus einem Ordner auf der Plattform …" }),
    );
    const folders = within(await screen.findByRole("dialog", { hidden: true }));
    await user.click(
      await folders.findByRole("button", { name: /Seminar Medienbildung/, hidden: true }),
    );
    await user.click(await folders.findByRole("button", { name: "Ablaufplan.md", hidden: true }));
    write(await field("Ablaufplan.md"), "Neuer Plan");

    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const saved = vi.fn();
    mockServer.use(
      http.put(FOLDER_FILE, async () => {
        saved();
        await released;
      }),
    );
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await signOutFromMenu(user);
    await (await question(SIGN_OUT)).answer(user, "Speichern");
    release();
    expect(await screen.findByRole("button", { name: "Im Browser anmelden" })).toBeVisible();
    expect(saved).toHaveBeenCalledOnce();
  });

  it("asks wherever signing out is offered", async () => {
    const app = await withDraft();
    const { user } = app;
    await goTo(app, "/settings");
    await user.click(await screen.findByRole("button", { name: "Abmelden" }));
    await (await question(SIGN_OUT)).answer(user, "Abbrechen");
    await noQuestion();

    await refuse(app, 403);
    await user.click(await screen.findByRole("button", { name: "Mit anderem Konto anmelden" }));
    expect((await question(SIGN_OUT)).names()).toEqual(["Notizblock"]);
  });
});

describe("the other ways out with unsaved text", () => {
  it("„Beenden“ in the tray asks before the app ends", async () => {
    const { user, events } = await withDraft();
    const quit = vi.spyOn(events, "quit");
    const report = vi.spyOn(events, "setUnsaved");
    act(() => events.emitQuit());
    const asked = await question("Vor dem Beenden speichern?");
    // The core learns that somebody asks.
    expect(report).toHaveBeenLastCalledWith(true);
    await asked.answer(user, "Abbrechen");
    await noQuestion();
    expect(quit).not.toHaveBeenCalled();

    act(() => events.emitQuit());
    await (await question("Vor dem Beenden speichern?")).answer(user, "Nicht speichern");
    await waitFor(() => expect(quit).toHaveBeenCalledOnce());
  });

  it("„Beenden“ ends the app at once when nothing is unsaved any more", async () => {
    const { events } = await withDraft();
    const quit = vi.spyOn(events, "quit");
    write(await field("Notizblock"), "");
    act(() => events.emitQuit());
    expect(quit).toHaveBeenCalledOnce();
  });

  it("an update asks once it is downloaded, so what was written meanwhile counts", async () => {
    const restart = vi.fn();
    const available = { version: "0.2.0", currentVersion: "0.1.0", notes: null };
    const updates = createFakeUpdates({ available, restart });
    let downloaded = () => {};
    vi.spyOn(updates, "download").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          downloaded = resolve;
        }),
    );
    const app = await withDraft({ updates });
    const { user } = app;
    await goTo(app, "/settings");
    await user.click(await screen.findByRole("button", { name: "Jetzt aktualisieren" }));
    expect(screen.queryByRole("alertdialog", { hidden: true })).not.toBeInTheDocument();
    downloaded();
    await (await question("Vor dem Update speichern?")).answer(user, "Abbrechen");
    await noQuestion();
    expect(restart).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Jetzt aktualisieren" }));
    await (await question("Vor dem Update speichern?")).answer(user, "Nicht speichern");
    await waitFor(() => expect(restart).toHaveBeenCalledOnce());
  });

  it("another instance asks before it signs out and restarts", async () => {
    mockServer.use(
      http.get("https://demo.uniaikit.de/api/v1/client/config/", () =>
        HttpResponse.json({ ...clientConfig, platform_name: "UniAiKit Demo" }),
      ),
    );
    const app = await withDraft();
    const { user, restart } = app;
    const connect = async () => {
      await user.click(await screen.findByRole("button", { name: "Instanz wechseln" }));
      const picker = within(await screen.findByRole("dialog", { hidden: true }));
      await user.click(picker.getByRole("button", { name: "demo.uniaikit.de", hidden: true }));
      await user.click(await picker.findByRole("button", { name: "Verbinden", hidden: true }));
      return question("Vor dem Wechsel speichern?");
    };
    await goTo(app, "/settings");
    await (await connect()).answer(user, "Abbrechen");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Instanz wechseln" })).toHaveFocus(),
    );
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    expect(restart).not.toHaveBeenCalled();

    await (await connect()).answer(user, "Nicht speichern");
    await waitFor(() => expect(restart).toHaveBeenCalledOnce());
  });

  it("loading the page anew asks with the browser's words", async () => {
    const reload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await withDraft();
    expect(reload()).toBe(true);
    write(await field("Notizblock"), "");
    expect(reload()).toBe(false);
  });
});

describe("an expired sign-in", () => {
  it("keeps the texts for the same account and for no other", async () => {
    const app = await withDraft();
    const { user } = app;
    const signInAgain = async () => {
      await refuse(app, 401);
      const signIn = await screen.findByRole("button", { name: "Im Browser anmelden" });
      mockServer.resetHandlers();
      return () => user.click(signIn);
    };
    await (await signInAgain())();
    expect(await field("Notizblock")).toHaveValue("Mein Entwurf");

    const signIn = await signInAgain();
    mockServer.use(
      http.get(ME, () => HttpResponse.json({ ...me, user: { ...me.user, id: "somebody-else" } })),
    );
    await signIn();
    await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
    await goTo(app, "/editor");
    expect(await field("Notizblock")).toHaveValue("");
  });
});
