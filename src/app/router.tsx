/**
 * The main window's views. Hash history because
 * the app is served from a custom protocol without a server to rewrite URLs.
 */
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { ErrorState } from "@/components/ErrorState";
import { ChatsView } from "@/features/chats/ChatsView";
import { FoldersView } from "@/features/folders/FoldersView";
import { HistoryView } from "@/features/history/HistoryView";
import { RunDetailView } from "@/features/history/RunDetailView";
import { SettingsView } from "@/features/settings/SettingsView";
import { StartView } from "@/features/start/StartView";
import { ToolPage } from "@/features/tools/ToolPage";
import { ToolsView } from "@/features/tools/ToolsView";
import { AppShell } from "./AppShell";

const rootRoute = createRootRoute({ component: AppShell });

const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: StartView,
});
const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const chatsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chats",
  // `c`: the open conversation; `bot`: the chatbot of a chat not stored yet.
  validateSearch: (search: Record<string, unknown>): { c?: string; bot?: string } => {
    const c = nonEmpty(search.c);
    const bot = nonEmpty(search.bot);
    return c !== undefined ? { c } : bot !== undefined ? { bot } : {};
  },
  component: function ChatsRoute() {
    const { c, bot } = chatsRoute.useSearch();
    return <ChatsView conversationId={c} chatbotId={bot} />;
  },
});
const kiChatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ki-chat",
  // `c`: the open KI-Chat conversation; none for a new one.
  validateSearch: (search: Record<string, unknown>): { c?: string } => {
    const c = nonEmpty(search.c);
    return c !== undefined ? { c } : {};
  },
  component: function KiChatRoute() {
    const { c } = kiChatRoute.useSearch();
    return <ChatsView scope="ki-chat" conversationId={c} />;
  },
});
const toolsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tools",
  component: ToolsView,
});
const toolRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tools/$toolId",
  // `rerun`: the id of an earlier run whose settings fill the form („Erneut ausführen“).
  validateSearch: (search: Record<string, unknown>): { rerun?: string } => {
    const rerun = nonEmpty(search.rerun);
    return rerun !== undefined ? { rerun } : {};
  },
  component: function ToolRoute() {
    const { toolId } = toolRoute.useParams();
    const { rerun } = toolRoute.useSearch();
    return <ToolPage toolId={toolId} rerunId={rerun} />;
  },
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history",
  component: HistoryView,
});
const runRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history/$runId",
  component: function RunRoute() {
    const { runId } = runRoute.useParams();
    return <RunDetailView runId={runId} />;
  },
});
const foldersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/folders",
  component: FoldersView,
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsView,
});

const routeTree = rootRoute.addChildren([
  startRoute,
  kiChatRoute,
  chatsRoute,
  toolsRoute,
  toolRoute,
  historyRoute,
  runRoute,
  foldersRoute,
  settingsRoute,
]);

export function createAppRouter(history: RouterHistory = createHashHistory()) {
  return createRouter({
    routeTree,
    history,
    defaultPreload: false,
    // A view that fails to render shows the error inside the shell; the rail stays usable.
    defaultErrorComponent: ({ error, reset }) => <ErrorState error={error} onRetry={reset} />,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
