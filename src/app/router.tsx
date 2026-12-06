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
import { ChatsView } from "@/features/chats/ChatsView";
import { FoldersView } from "@/features/folders/FoldersView";
import { HistoryView } from "@/features/history/HistoryView";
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
  component: function ToolRoute() {
    const { toolId } = toolRoute.useParams();
    return <ToolPage toolId={toolId} />;
  },
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history",
  component: HistoryView,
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
  foldersRoute,
  settingsRoute,
]);

export function createAppRouter(history: RouterHistory = createHashHistory()) {
  return createRouter({ routeTree, history, defaultPreload: false });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
