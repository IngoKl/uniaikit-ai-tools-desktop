import { QueryClient } from "@tanstack/react-query";
import { isApiError } from "@/api/errors";

/** Retries only what a retry can fix: network trouble and server errors. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (!isApiError(error)) return false;
  return error.isNetwork || error.status >= 500;
}

/**
 * Nothing waits for Windows to report a connection: signing out, the
 * recordings and everything else the native core answers work without one,
 * and a call to the platform fails on its own and says why.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetry,
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        networkMode: "always",
        // Off by default in that mode.
        refetchOnReconnect: true,
      },
      mutations: { retry: false, networkMode: "always" },
    },
  });
}

/** Every query key in one place, so invalidation stays consistent. */
export const queryKeys = {
  session: ["session"] as const,
  /** Why the last sign-out failed; set only by `useSignOut`, shown by the sign-in view. */
  signOutError: ["session", "sign-out-error"] as const,
  clientConfig: ["client-config"] as const,
  me: ["me"] as const,
  tools: ["tools", "desktop"] as const,
  /** Every run query; invalidate this after a run ends. */
  runs: ["runs"] as const,
  /** One page of the Verlauf; `toolId` `null` lists every tool's runs. */
  runPage: (toolId: string | null, offset: number) => ["runs", "page", toolId, offset] as const,
  run: (id: string) => ["runs", "detail", id] as const,
  /** The newest runs for Start (most used tools, recent results). */
  recentRuns: ["runs", "recent"] as const,
  chatbots: ["chatbots"] as const,
  /** Every conversation query; invalidate this after a chat turn. */
  conversations: ["conversations"] as const,
  /** `scope`: `ki-chat` (only the KI-Chat's) or `chats` (all others). */
  conversationList: (scope: string, query: string) =>
    ["conversations", "list", scope, query] as const,
  conversation: (id: string) => ["conversations", "detail", id] as const,
  /** The newest conversations for Start. */
  recentConversations: ["conversations", "recent"] as const,
  /** Folders on this PC granted to the KI-Chat (kept by the native core, per instance and account). */
  localFolders: ["local-folders"] as const,
  /** Every inbox query; invalidate this after a write (read, delete, „Alle gelesen“). */
  inbox: ["inbox"] as const,
  /** One list page; `kind` `null` lists all kinds. */
  inboxPage: (kind: string | null, unread: boolean, limit: number) =>
    ["inbox", "page", kind, unread, limit] as const,
  inboxMessage: (id: string) => ["inbox", "message", id] as const,
  /** A value of the native core's local store (docs/architecture.md#local-data). */
  localStore: (key: string) => ["local-store", key] as const,
  /** Nib's profile and settings (`getNibProfile`). */
  nibProfile: ["nib", "profile"] as const,
  /** Nib's memories (`listNibMemories`). */
  nibMemories: ["nib", "memories"] as const,
  /** Every Lernbegleitung query; invalidate this after a turn or a change. */
  learning: ["learning"] as const,
  learningState: ["learning", "state"] as const,
  learningOverview: (thread: string) => ["learning", "overview", thread] as const,
  learningHistory: (thread: string) => ["learning", "history", thread] as const,
  learningSessions: ["learning", "sessions"] as const,
  /** The tool behind the editor's „KI-Hilfe“ (`getWritingHelp`). */
  writingHelp: ["editor", "writing-help"] as const,
  /** Every query on the person's platform folders; invalidate after a save. */
  folders: ["folders"] as const,
  folderList: (query: string) => ["folders", "list", query] as const,
  folderTree: (id: string) => ["folders", "tree", id] as const,
  /** Every App Builder query. */
  apps: ["apps"] as const,
  /** The apps, searched by `query` (empty: all). */
  appList: (query: string) => ["apps", "list", query] as const,
  /** Every flashcard query; a rating invalidates the deck list. */
  flashcards: ["flashcards"] as const,
  flashcardDecks: ["flashcards", "decks"] as const,
  flashcardSession: (deckId: string) => ["flashcards", "session", deckId] as const,
  flashcardToday: ["flashcards", "today"] as const,
  flashcardMedia: (deckId: string, name: string) => ["flashcards", "media", deckId, name] as const,
  /** Every course query; a start or an advance invalidates the list. */
  courses: ["courses"] as const,
  courseList: ["courses", "list"] as const,
  course: (courseId: string) => ["courses", "detail", courseId] as const,
  courseStep: (courseId: string, stepId: string) => ["courses", "step", courseId, stepId] as const,
  courseResults: (courseId: string) => ["courses", "results", courseId] as const,
  courseLearners: (courseId: string) => ["courses", "learners", courseId] as const,
  courseLearningPath: (courseId: string) => ["courses", "path", courseId] as const,
  courseReset: (courseId: string) => ["courses", "reset", courseId] as const,
  courseMedia: (courseId: string, assetId: string) =>
    ["courses", "media", courseId, assetId] as const,
  /** The meeting recorder's tools and limits (`getMeetingRecorder`). */
  meetingRecorder: ["meeting-recorder"] as const,
  /** Every query on recordings kept by the native core; `meeting://changed` invalidates it. */
  meetings: ["meetings"] as const,
  meetingList: ["meetings", "list"] as const,
  meetingTranscript: (id: string, chars: number) => ["meetings", "transcript", id, chars] as const,
  meetingAnalysis: (id: string, analysisId: string) =>
    ["meetings", "analysis", id, analysisId] as const,
  /** The person's meetings on the platform (`listMeetings`). */
  platformMeetings: ["platform-meetings"] as const,
  platformMeeting: (id: string) => ["platform-meetings", id] as const,
  /** `listMeetings?q=`; under `platformMeetings`, so a sync's invalidation reaches it. */
  platformMeetingSearch: (query: string) => ["platform-meetings", "search", query] as const,
  /** Whether a newer app version is out (docs/architecture.md#updates); `update://available` invalidates it. */
  update: ["update"] as const,
  /** Whether Windows starts the app („Mit Windows starten“). */
  autostart: ["autostart"] as const,
};
