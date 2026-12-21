/**
 * Nib's transcript, which the client keeps (contract: `startAssistantTurn`).
 *
 * It lives in the native core's local store (`nib.transcript`, per instance
 * and account, wiped on sign-out), as the web keeps it in localStorage
 * (`utilities/static/utilities/assistants/store.js`). Every sent message
 * travels with the next turn as `conversation`, each answer with the
 * `signature` its `result.assistant` carried; an answer without one is
 * screened like the person's own text. A message the server never answered
 * stays as `unsent` so it can be sent or edited again, but is never part of
 * the history. Cards ride on the answer they came with, so their state
 * survives a restart. Messages older than `TRANSCRIPT_KEEP_DAYS` are dropped
 * when the transcript is read and again with every change
 * (`pruneTranscript`), and the core prunes the stored transcript every 24
 * hours whether or not the Nib view is open (`src-tauri/src/retention.rs`,
 * which keeps the same number): the same 30 days the core keeps the earlier
 * versions of replaced files.
 */
import type { AssistantTurnRequest } from "@/api/types";
import {
  type AssistantAnswer,
  type CardActivity,
  type CardProposal,
  readActivities,
  readProposals,
  readQuickReplies,
  readSuggestions,
  type Suggestion,
} from "@/features/assistants/answer";

export const TRANSCRIPT_KEY = "nib.transcript";
/** How long a message stays in the transcript. */
export const TRANSCRIPT_KEEP_DAYS = 30;
const VERSION = 1;

export interface NibQuestion {
  id: string;
  role: "user";
  content: string;
  at: string;
  /** Set while the server has not answered it. */
  unsent?: { reason: string };
}

export interface NibAnswer {
  id: string;
  role: "assistant";
  content: string;
  at: string;
  signature: string | null;
  proposals: CardProposal[];
  activities: CardActivity[];
  suggestions: Suggestion[];
  quickReplies: string[];
}

export type NibMessage = NibQuestion | NibAnswer;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function newId(): string {
  return crypto.randomUUID();
}

function readMessage(raw: unknown): NibMessage | null {
  if (!isObject(raw) || typeof raw.content !== "string") return null;
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : newId();
  const at = typeof raw.at === "string" ? raw.at : "";
  if (raw.role === "user") {
    const question: NibQuestion = { id, role: "user", content: raw.content, at };
    if (isObject(raw.unsent)) {
      question.unsent = { reason: typeof raw.unsent.reason === "string" ? raw.unsent.reason : "" };
    }
    return question;
  }
  if (raw.role === "assistant") {
    return {
      id,
      role: "assistant",
      content: raw.content,
      at,
      signature: typeof raw.signature === "string" && raw.signature !== "" ? raw.signature : null,
      proposals: readProposals(raw.proposals),
      activities: readActivities(raw.activities),
      suggestions: readSuggestions(raw.suggestions),
      quickReplies: readQuickReplies(raw.quickReplies),
    };
  }
  return null;
}

/** The stored transcript, checked message by message; anything unreadable is dropped. */
export function readTranscript(raw: unknown): NibMessage[] {
  if (!isObject(raw) || !Array.isArray(raw.messages)) return [];
  return raw.messages.map(readMessage).filter((message): message is NibMessage => message !== null);
}

/**
 * The messages that are not older than `TRANSCRIPT_KEEP_DAYS`. A message
 * whose time cannot be read stays (its age is unknown, not over the limit).
 */
export function pruneTranscript(
  messages: readonly NibMessage[],
  now: number = Date.now(),
): NibMessage[] {
  const oldest = now - TRANSCRIPT_KEEP_DAYS * 24 * 60 * 60 * 1000;
  return messages.filter((message) => {
    const at = Date.parse(message.at);
    return Number.isNaN(at) || at >= oldest;
  });
}

export function storedTranscript(messages: readonly NibMessage[]): Json | null {
  return messages.length === 0 ? null : { version: VERSION, messages };
}

/** What a turn sends as `conversation`: every sent message, answers with their signature. */
type Conversation = NonNullable<AssistantTurnRequest["conversation"]>;

export function historyOf(messages: readonly NibMessage[]): Conversation {
  return messages
    .filter((message) => !(message.role === "user" && message.unsent) && message.content.trim())
    .map((message) =>
      message.role === "assistant" && message.signature !== null
        ? { role: message.role, content: message.content, signature: message.signature }
        : { role: message.role, content: message.content },
    );
}

/** The answer as kept in the transcript; `null` when it carries nothing to show. */
export function answerMessage(answer: AssistantAnswer): NibAnswer | null {
  const empty =
    answer.response.trim() === "" &&
    answer.proposals.length === 0 &&
    answer.activities.length === 0 &&
    answer.suggestions.length === 0;
  if (empty) return null;
  return {
    id: newId(),
    role: "assistant",
    content: answer.response,
    at: new Date().toISOString(),
    signature: answer.signature,
    proposals: answer.proposals,
    activities: answer.activities,
    suggestions: answer.suggestions,
    quickReplies: answer.quickReplies,
  };
}

/** The quick replies of the last answer, unless a question came after it. */
export function lastQuickReplies(messages: readonly NibMessage[]): string[] {
  const last = messages.at(-1);
  return last?.role === "assistant" ? last.quickReplies : [];
}
