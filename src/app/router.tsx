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
import { AppsView } from "@/features/apps/AppsView";
import { ChatsView } from "@/features/chats/ChatsView";
import { CoursesView } from "@/features/courses/CoursesView";
import { DictationSettingsView } from "@/features/dictation/DictationSettingsView";
import { EditorView } from "@/features/editor/EditorView";
import { FlashcardsView } from "@/features/flashcards/FlashcardsView";
import { HistoryView } from "@/features/history/HistoryView";
import { historyFilter } from "@/features/history/history";
import { RunDetailView } from "@/features/history/RunDetailView";
import { InboxView } from "@/features/inbox/InboxView";
import { LearningView } from "@/features/learning/LearningView";
import { MeetingsView } from "@/features/meetings/MeetingsView";
import { NibView } from "@/features/nib/NibView";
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
const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/editor",
  component: EditorView,
});
// The meetings view: meeting recordings (`r`: the open recording;
// `view=new`: the recorder, apart from the list).
const meetingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/meetings",
  validateSearch: (search: Record<string, unknown>): { r?: string; p?: string; view?: "new" } => {
    if (search.view === "new") return { view: "new" };
    const r = nonEmpty(search.r);
    if (r !== undefined) return { r };
    const p = nonEmpty(search.p);
    return p !== undefined ? { p } : {};
  },
  component: function MeetingsRoute() {
    const { r, p, view } = meetingsRoute.useSearch();
    return <MeetingsView selectedId={r} platformId={p} recorderOpen={view === "new"} />;
  },
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history",
  // `tool`: only this tool's runs; `offset`: the page.
  validateSearch: historyFilter,
  component: function HistoryRoute() {
    return <HistoryView filter={historyRoute.useSearch()} />;
  },
});
const runRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history/$runId",
  // The list the run was opened from, for the way back.
  validateSearch: historyFilter,
  component: function RunRoute() {
    const { runId } = runRoute.useParams();
    return <RunDetailView runId={runId} list={runRoute.useSearch()} />;
  },
});
// The views for inbox, apps, assistants (Nib, Lernbegleitung).
const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  // `m`: the open message.
  validateSearch: (search: Record<string, unknown>): { m?: string } => {
    const m = nonEmpty(search.m);
    return m !== undefined ? { m } : {};
  },
  component: function InboxRoute() {
    const { m } = inboxRoute.useSearch();
    return <InboxView messageId={m} />;
  },
});
const appsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/apps",
  component: AppsView,
});
const flashcardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/karteikarten",
  // `deck`: the deck being studied; `today`: „Heute lernen“; neither for the list.
  validateSearch: (search: Record<string, unknown>): { deck?: string; today?: true } => {
    const deck = nonEmpty(search.deck);
    if (deck !== undefined) return { deck };
    return search.today === true || search.today === "1" || search.today === 1
      ? { today: true }
      : {};
  },
  component: function FlashcardsRoute() {
    const { deck, today } = flashcardsRoute.useSearch();
    return <FlashcardsView deckId={deck} today={today === true} />;
  },
});
// Kurse: the list, one course and one step of it.
const coursesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/kurse",
  component: CoursesView,
});
const courseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/kurse/$courseId",
  // `ansicht`: the views the author may switch on, „Lernende“ and „Mein Lernweg“.
  validateSearch: (search: Record<string, unknown>): { ansicht?: "lernende" | "lernweg" } =>
    search.ansicht === "lernende" || search.ansicht === "lernweg"
      ? { ansicht: search.ansicht }
      : {},
  component: function CourseRoute() {
    const { courseId } = courseRoute.useParams();
    const { ansicht } = courseRoute.useSearch();
    return (
      <CoursesView
        courseId={courseId}
        view={ansicht === "lernende" ? "learners" : ansicht === "lernweg" ? "path" : "course"}
      />
    );
  },
});
const courseStepRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/kurse/$courseId/$stepId",
  component: function CourseStepRoute() {
    const { courseId, stepId } = courseStepRoute.useParams();
    return <CoursesView courseId={courseId} stepId={stepId} />;
  },
});
const nibRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/nib",
  // `pane=settings`: Nib's settings pane (linked from Einstellungen).
  validateSearch: (search: Record<string, unknown>): { pane?: "settings" } =>
    search.pane === "settings" ? { pane: "settings" } : {},
  component: function NibRoute() {
    const { pane } = nibRoute.useSearch();
    return <NibView pane={pane ?? "chat"} />;
  },
});
const learningRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/lernen",
  // `pane`: the logged Lerneinheiten (`sessions`) or the settings; none for the chat.
  validateSearch: (search: Record<string, unknown>): { pane?: "sessions" | "settings" } =>
    search.pane === "sessions" || search.pane === "settings" ? { pane: search.pane } : {},
  component: function LearningRoute() {
    const { pane } = learningRoute.useSearch();
    return <LearningView pane={pane ?? "chat"} />;
  },
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsView,
});

const dictationSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/dictation",
  component: DictationSettingsView,
});

const routeTree = rootRoute.addChildren([
  startRoute,
  kiChatRoute,
  chatsRoute,
  toolsRoute,
  toolRoute,
  editorRoute,
  meetingsRoute,
  historyRoute,
  runRoute,
  inboxRoute,
  appsRoute,
  flashcardsRoute,
  coursesRoute,
  courseRoute,
  courseStepRoute,
  nibRoute,
  learningRoute,
  settingsRoute,
  dictationSettingsRoute,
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
