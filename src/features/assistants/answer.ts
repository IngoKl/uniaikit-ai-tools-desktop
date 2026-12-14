/**
 * An assistant's answer as the app keeps and shows it: the `result.assistant`
 * of an `assistant_turn` run (contract 1.2.0, `AssistantResult`), checked
 * field by field. Shared by Nib and the Lernbegleitung.
 *
 * Everything in it is untrusted: Markdown goes only through `MarkdownView`,
 * the rest is shown as plain text. The set of fields is open; what this
 * client does not know is dropped, never an error. The same checks run on
 * a transcript read back from the local store, so a value the store kept
 * from an older version cannot break the view.
 */
import type { AssistantResult } from "@/api/types";

/** The card's state, as the web's proposal card keeps it (`proposal-card.js`). */
export type ProposalState =
  | "pending"
  | "sending"
  | "applied"
  | "failed"
  | "dismissed"
  | "undone"
  | "closed";

const PROPOSAL_STATES: readonly ProposalState[] = [
  "pending",
  "sending",
  "applied",
  "failed",
  "dismissed",
  "undone",
  "closed",
];

/** The field types a card can edit; others are left out, as on the web. */
export type ProposalFieldType = "textarea" | "text" | "date" | "datetime" | "select" | "checkbox";
const FIELD_TYPES: readonly ProposalFieldType[] = [
  "textarea",
  "text",
  "date",
  "datetime",
  "select",
  "checkbox",
];

export interface ProposalField {
  name: string;
  label: string;
  type: ProposalFieldType;
  required: boolean;
  help: string;
  options: { value: string; label: string }[];
  maxLength: number | null;
}

export interface ProposalOutcome {
  /** What applying it did, from the server. */
  message: string;
  /** A web address the action produced. */
  link: string | null;
  /** Until when „Rückgängig machen“ applies (ISO 8601). */
  undoUntil: string | null;
}

export interface CardProposal {
  id: string;
  action: string;
  title: string;
  summary: string;
  destructive: boolean;
  slow: boolean;
  state: ProposalState;
  fields: ProposalField[];
  /** The values as the person left them; sent as `params` with „Ausführen“. */
  values: Record<string, unknown>;
  /** A batch's rows; `null` for a single action. */
  rows: { key: string; label: string }[] | null;
  /** The kept rows' keys. */
  selected: string[];
  /** A changed value shown as before → after. */
  before: { field: string; value: string } | null;
  outcome: ProposalOutcome | null;
  /** Why the last decision did not go through. */
  notice: string;
}

export interface CardActivity {
  id: string;
  action: string;
  /** Open set: `applied`, `undone`. */
  state: string;
  summary: string;
  link: string | null;
  undoUntil: string | null;
  notice: string;
}

/** A suggested tool (open set of fields; `id`, `name`, `full_url` are read). */
export interface Suggestion {
  id: string | null;
  name: string;
  description: string;
  /** An emoji, when the server sends one. */
  icon: string | null;
  /** The tool's page on the web: a path on the instance. */
  webPath: string | null;
}

/** An unlocked achievement or a level reached, for a toast. */
export interface Reward {
  title: string;
  label: string | null;
  icon: string | null;
  description: string | null;
}

export interface AssistantAnswer {
  /** The answer (Markdown, untrusted). */
  response: string;
  /** Nib: sent back with this answer in the next turn's history. */
  signature: string | null;
  proposals: CardProposal[];
  activities: CardActivity[];
  suggestions: Suggestion[];
  quickReplies: string[];
  notices: string[];
  rewards: Reward[];
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown): string[] =>
  list(value).filter((item): item is string => typeof item === "string" && item.trim() !== "");

/** Only addresses a browser may open: http(s). */
export function safeLink(value: unknown): string | null {
  const raw = textOrNull(value);
  if (raw === null) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function initialState(status: unknown): ProposalState {
  switch (status) {
    case "pending":
    case undefined:
      return "pending";
    case "applied":
    case "dismissed":
    case "undone":
      return status;
    default:
      return "closed";
  }
}

function readField(raw: unknown): ProposalField | null {
  if (!isObject(raw) || typeof raw.name !== "string" || raw.name === "") return null;
  const type = FIELD_TYPES.find((known) => known === raw.type);
  if (type === undefined) return null;
  const options = list(raw.options).flatMap((option) => {
    // The web sends `[value, label]` pairs; `{value, label}` is read too.
    if (Array.isArray(option) && option.length >= 2) {
      return [{ value: String(option[0]), label: String(option[1]) }];
    }
    if (isObject(option) && option.value !== undefined) {
      return [{ value: String(option.value), label: text(option.label) || String(option.value) }];
    }
    return [];
  });
  const maxLength =
    typeof raw.max_length === "number" && Number.isInteger(raw.max_length) && raw.max_length > 0
      ? raw.max_length
      : typeof raw.maxLength === "number" && raw.maxLength > 0
        ? raw.maxLength
        : null;
  return {
    name: raw.name,
    label: text(raw.label) || raw.name,
    type,
    required: raw.required === true,
    help: text(raw.help),
    options,
    maxLength,
  };
}

function readOutcome(raw: unknown): ProposalOutcome | null {
  if (!isObject(raw)) return null;
  return {
    message: text(raw.message),
    link: safeLink(raw.link),
    undoUntil: textOrNull(raw.undoUntil),
  };
}

/**
 * A proposal from the wire (`AssistantProposal`) or from the store (a
 * {@link CardProposal}). A stored `sending` is a view left mid-request: the
 * server's claim makes a second decision safe, so the card offers it again.
 */
export function readProposal(raw: unknown): CardProposal | null {
  if (!isObject(raw) || typeof raw.id !== "string" || raw.id === "") return null;
  const known = PROPOSAL_STATES.find((state) => state === raw.state);
  const state = known === undefined ? initialState(raw.status) : known;
  const rows = Array.isArray(raw.rows)
    ? raw.rows.flatMap((row) =>
        isObject(row) && typeof row.key === "string"
          ? [{ key: row.key, label: text(row.label) || row.key }]
          : [],
      )
    : null;
  const selected = Array.isArray(raw.selected)
    ? strings(raw.selected)
    : (rows ?? []).map((row) => row.key);
  const before =
    isObject(raw.before) && typeof raw.before.field === "string"
      ? { field: raw.before.field, value: text(raw.before.value) }
      : null;
  const values = isObject(raw.values)
    ? { ...raw.values }
    : isObject(raw.params)
      ? { ...raw.params }
      : {};
  return {
    id: raw.id,
    action: text(raw.action),
    title: text(raw.title),
    summary: text(raw.summary),
    destructive: raw.destructive === true,
    slow: raw.slow === true,
    state: state === "sending" ? "pending" : state,
    fields: list(raw.fields).flatMap((field) => {
      const read = readField(field);
      return read === null ? [] : [read];
    }),
    values,
    rows,
    selected,
    before,
    outcome: readOutcome(raw.outcome),
    notice: text(raw.notice),
  };
}

/** An activity from the wire (`AssistantActivity`) or from the store. */
export function readActivity(raw: unknown): CardActivity | null {
  if (!isObject(raw) || typeof raw.id !== "string" || raw.id === "") return null;
  return {
    id: raw.id,
    action: text(raw.action),
    state: text(raw.state) || "applied",
    summary: text(raw.summary),
    link: safeLink(raw.link),
    undoUntil: textOrNull(raw.undoUntil) ?? textOrNull(raw.undo_until),
    notice: text(raw.notice),
  };
}

/** A suggested tool; one without a name is left out (the web shows none either). */
export function readSuggestion(raw: unknown): Suggestion | null {
  if (!isObject(raw)) return null;
  const name = text(raw.name).trim();
  if (name === "") return null;
  const path = text(raw.webPath) || text(raw.full_url);
  return {
    id: textOrNull(raw.id),
    name,
    description: text(raw.description),
    icon: textOrNull(raw.icon),
    // Only a path on the instance; the app adds the instance's address.
    webPath: path.startsWith("/") && !path.startsWith("//") ? path : null,
  };
}

function readReward(raw: unknown): Reward | null {
  if (!isObject(raw)) return null;
  const title = text(raw.title).trim();
  if (title === "") return null;
  return {
    title,
    label: textOrNull(raw.label),
    icon: textOrNull(raw.icon),
    description: textOrNull(raw.description),
  };
}

function present<T>(items: (T | null)[]): T[] {
  return items.filter((item): item is T => item !== null);
}

export function readProposals(value: unknown): CardProposal[] {
  return present(list(value).map(readProposal));
}

export function readActivities(value: unknown): CardActivity[] {
  return present(list(value).map(readActivity));
}

export function readSuggestions(value: unknown): Suggestion[] {
  return present(list(value).map(readSuggestion));
}

export function readQuickReplies(value: unknown): string[] {
  return strings(value).map((reply) => reply.trim());
}

/**
 * The answer of a finished turn. `markdown` (`RunResult.markdown`) stands in
 * when `assistant` is missing, e.g. a run from an older server.
 */
export function readAnswer(
  assistant: AssistantResult | undefined,
  markdown: string,
): AssistantAnswer {
  const raw: Json = isObject(assistant) ? assistant : {};
  return {
    response: typeof raw.response === "string" ? raw.response : markdown,
    signature: textOrNull(raw.signature),
    proposals: readProposals(raw.proposals),
    activities: readActivities(raw.activities),
    suggestions: readSuggestions(raw.suggestions),
    quickReplies: readQuickReplies(raw.quick_replies),
    notices: strings(raw.notices),
    rewards: present(
      [...list(raw.unlocked_achievements), ...list(raw.pending_level_ups)].map(readReward),
    ),
  };
}

/** Whether „Rückgängig machen“ still applies at `now` (ms). */
export function canUndo(undoUntil: string | null, now: number): boolean {
  if (undoUntil === null) return false;
  const deadline = Date.parse(undoUntil);
  return !Number.isNaN(deadline) && deadline > now;
}

/** Whether a card can still be decided. */
export function isDecidable(proposal: CardProposal): boolean {
  return proposal.state === "pending" || proposal.state === "failed";
}
