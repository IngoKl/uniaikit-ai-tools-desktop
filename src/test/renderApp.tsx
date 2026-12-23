/**
 * Renders the whole app against the mock platform, as a person would see it.
 * The browser bridge stands in for Tauri; MSW answers the platform calls.
 */

import { createMemoryHistory } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { http } from "msw";
import { setupServer } from "msw/node";
import { StrictMode } from "react";
import { vi } from "vitest";
import { App, InstanceSetupApp } from "@/app/App";
import { createQueryClient } from "@/app/queryClient";
import { createAppRouter } from "@/app/router";
import { createServices } from "@/app/services";
import { AgentInk } from "@/features/desktopAgent/AgentInk";
import { AgentPillApp } from "@/features/desktopAgent/AgentPillApp";
import { QuickBarApp } from "@/features/quickBar/QuickBarApp";
import { createI18n } from "@/i18n";
import { createHandlers } from "@/mocks/handlers";
import { type SaveFormat, STORE_KEYS, type UpdatesBridge } from "@/platform/bridge";
import {
  createBrowserBridge,
  MOCK_PLATFORM_URL,
  postScreenAnswer,
  storeBrowserInstance,
} from "@/platform/browser";
import { createBrowserAppEvents, createBrowserStore } from "@/platform/browserLocal";
import type { DictationBridge } from "@/platform/dictation";
import {
  createFakeScreenAgent,
  type FakeScreenAgent,
  type FakeScreenAgentOptions,
} from "@/platform/fakeScreenAgent";
import type { FakeToolFolders } from "@/platform/fakeToolFolders";
import type { MeetingsBridge } from "@/platform/meetings";

export const mockServer = setupServer(...createHandlers({ frameDelayMs: 0 }));

/** Holds back the events of every run until the returned function is called. */
export function holdRunEvents(): () => void {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockServer.use(http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`, () => held));
  return release;
}

export interface RenderAppOptions {
  path?: string;
  signedIn?: boolean;
  /** The person's pick in the save dialog; `null` cancels. Defaults to the first format. */
  chooseSaveFormat?: (formats: readonly SaveFormat[]) => SaveFormat | null;
  /** The meeting recorder's stand-in; defaults to an empty `createFakeMeetings()`. */
  meetings?: MeetingsBridge;
  /** The updater's stand-in; defaults to `createFakeUpdates()` (up to date). */
  updates?: UpdatesBridge;
  /** The folders for tools that take files; defaults to the sample folders. */
  toolFolders?: FakeToolFolders;
  /** Render inside React's StrictMode, as `npm run dev` does. */
  strict?: boolean;
  /** Dictation's stand-in; defaults to `createFakeDictation()` (no platform settings). */
  dictation?: DictationBridge;
  /**
   * The answer to the usage-report question; defaults to declined, so the
   * question does not cover the view under test. `null`: not asked yet.
   */
  telemetry?: boolean | null;
}

/** The app's own query client; a failure shows at once, and nothing counts as fresh. */
function testQueryClient() {
  const queryClient = createQueryClient();
  const { queries, mutations } = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    queries: { ...queries, retry: false, staleTime: 0 },
    ...(mutations && { mutations }),
  });
  return queryClient;
}

function testBridge(
  chooseSaveFormat?: RenderAppOptions["chooseSaveFormat"],
  meetings?: MeetingsBridge,
  updates?: UpdatesBridge,
  dictation?: DictationBridge,
  toolFolders?: FakeToolFolders,
) {
  const storage = window.sessionStorage;
  const restart = vi.fn();
  /** Files the app wrote, instead of downloads. */
  const saveFile = vi.fn<(fileName: string, bytes: Uint8Array) => void>();
  /** Emits what the core's poller and toast clicks would (`emitUnreadCount`, `emitNavigate`). */
  const events = createBrowserAppEvents();
  const openNotices = vi.fn();
  const bridge = createBrowserBridge({
    storage,
    fetch: (request) => globalThis.fetch(request),
    restart,
    saveFile,
    openNotices,
    events,
    ...(chooseSaveFormat && { chooseSaveFormat }),
    ...(meetings && { meetings }),
    ...(updates && { updates }),
    ...(dictation && { dictation }),
    ...(toolFolders && { toolFolders }),
  });
  return { bridge, storage, restart, saveFile, openNotices, events };
}

/** First start: no instance chosen yet. */
export async function renderInstanceSetup() {
  window.sessionStorage.clear();
  const { bridge, storage, restart } = testBridge();
  const result = render(<InstanceSetupApp bridge={bridge} i18n={await createI18n("de")} />);
  return { ...result, bridge, storage, restart };
}

export async function renderApp({
  path = "/",
  signedIn = true,
  chooseSaveFormat,
  meetings,
  updates,
  dictation,
  toolFolders,
  strict = false,
  telemetry = false,
}: RenderAppOptions = {}) {
  window.sessionStorage.clear();
  storeBrowserInstance(window.sessionStorage, MOCK_PLATFORM_URL);
  const { bridge, storage, restart, saveFile, openNotices, events } = testBridge(
    chooseSaveFormat,
    meetings,
    updates,
    dictation,
    toolFolders,
  );
  if (signedIn) await bridge.auth.signIn();
  await bridge.store.set(STORE_KEYS.telemetry, telemetry);

  const services = await createServices(bridge, await createI18n("de"));
  const queryClient = testQueryClient();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));

  const app = <App services={services} queryClient={queryClient} router={router} />;
  const result = render(strict ? <StrictMode>{app}</StrictMode> : app);
  return {
    ...result,
    router,
    services,
    queryClient,
    storage,
    restart,
    saveFile,
    openNotices,
    events,
  };
}

/**
 * The quick bar window against the mock platform; `hide` records Esc and the
 * close button, `clipboard` is what the core answers for the clipboard (change
 * it with `setClipboard`, then `show`).
 */
export async function renderQuickBar({
  signedIn = true,
  clipboard = null,
}: {
  signedIn?: boolean;
  clipboard?: string | null;
} = {}) {
  window.sessionStorage.clear();
  storeBrowserInstance(window.sessionStorage, MOCK_PLATFORM_URL);
  const { bridge } = testBridge();
  if (signedIn) await bridge.auth.signIn();
  const services = await createServices(bridge, await createI18n("de"));
  const queryClient = testQueryClient();
  const shown = new Set<() => void>();
  let clipboardNow = clipboard;
  const quickBarWindow = {
    hide: vi.fn(() => Promise.resolve()),
    clipboardText: vi.fn(() => Promise.resolve(clipboardNow)),
    onShown: (listener: () => void) => {
      shown.add(listener);
      return () => shown.delete(listener);
    },
  };
  const result = render(
    <QuickBarApp services={services} queryClient={queryClient} window={quickBarWindow} />,
  );
  const show = () => {
    for (const listener of shown) listener();
  };
  const setClipboard = (text: string | null) => {
    clipboardNow = text;
  };
  return { ...result, services, queryClient, hide: quickBarWindow.hide, show, setClipboard };
}

/**
 * The agent pill window against the mock platform. `agent` is the core's
 * stand-in: it records `screen_execute`, `screen_stop`, the pill's states and
 * previews, and lets a test emit the core's events. The first-use notice is
 * marked as read unless `noticeSeen` is `false`.
 */
export async function renderAgentPill({
  signedIn = true,
  noticeSeen = true,
  agent: agentOptions = {},
}: {
  signedIn?: boolean;
  noticeSeen?: boolean;
  agent?: FakeScreenAgentOptions;
} = {}) {
  window.sessionStorage.clear();
  storeBrowserInstance(window.sessionStorage, MOCK_PLATFORM_URL);
  const fetchImpl = (request: Request) => globalThis.fetch(request);
  const agent: FakeScreenAgent = createFakeScreenAgent({
    executeMs: 0,
    post: postScreenAnswer(fetchImpl),
    noticeStore: createBrowserStore(window.sessionStorage),
    ...agentOptions,
  });
  const bridge = createBrowserBridge({
    storage: window.sessionStorage,
    fetch: fetchImpl,
    restart: vi.fn(),
    saveFile: vi.fn(),
    screenAgent: agent,
  });
  if (signedIn) await bridge.auth.signIn();
  await bridge.store.set(STORE_KEYS.desktopAgentNoticeSeen, noticeSeen);
  const services = await createServices(bridge, await createI18n("de"));
  const queryClient = testQueryClient();
  const result = render(<AgentPillApp services={services} queryClient={queryClient} />);
  return { ...result, services, agent };
}

/** The ink window around a fake core's marks. */
export function renderAgentInk(agent: FakeScreenAgent) {
  return render(<AgentInk bridge={agent.agentInk} />);
}
