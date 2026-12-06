/**
 * The main window's views (spec: „The Main Window“). Hash history because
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
const chatsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chats",
  component: ChatsView,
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
  validateSearch: (search: Record<string, unknown>): { rerun?: string } =>
    typeof search.rerun === "string" && search.rerun !== "" ? { rerun: search.rerun } : {},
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
