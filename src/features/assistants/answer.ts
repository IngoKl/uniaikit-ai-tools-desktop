/**
 * An assistant's answer as the app keeps and shows it: the `result.assistant`
 * of an `assistant_turn` run (contract 1.2.0, `AssistantResult`), checked
 * field by field. Shared by Nib and the Lernbegleitung.
 *
 * Everything in it is untrusted: Markdown goes only through `MarkdownView`,
 * the rest is shown as plain text. The set of fields is open; what this
 * client does not know is dropped, never an error. Server answers go through
 * the server readers, which read contract fields only; cards read back from
 * the local store go through the stored-card readers, so a value the store
 * kept from an older version cannot break the view. Links are opened only on
 * the instance (`instancePageUrl`, `instanceLink`), checked where they open.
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

/**
 * Backslashes and control characters (tab, newline, …) anywhere in an
 * address: the URL parser drops or rewrites them, so `/\\host` or
 * `/\t/host` would turn a path into another host.
 */
function hasUnsafeUrlChars(value: string): boolean {
  return [...value].some((char) => {
    const code = char.charCodeAt(0);
    return char === "\\" || code < 0x20 || code === 0x7f;
  });
}

/** Only addresses a browser may open: http(s), nothing the parser would rewrite. */
export function safeLink(value: unknown): string | null {
  const raw = textOrNull(value);
  if (raw === null || hasUnsafeUrlChars(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The instance's address as a URL whose path ends in `/`; `null` if unreadable. */
function instanceBase(platformUrl: string): URL | null {
  try {
    const base = new URL(platformUrl);
    if (!base.pathname.endsWith("/")) base.pathname = `${base.pathname}/`;
    base.search = "";
    base.hash = "";
    return base;
  } catch {
    return null;
  }
}

/**
 * A page on the instance, from a path the server sent (`full_url`). The path
 * is read under the instance's base path (an instance at `/kit` and a path
 * `/tools/x/` give `/kit/tools/x/`; a path that already starts with `/kit/`
 * is kept). After resolving, the address must have the instance's origin and
 * lie under its base path; anything else is `null`.
 */
export function instancePageUrl(path: unknown, platformUrl: string): string | null {
  const raw = textOrNull(path);
  const base = instanceBase(platformUrl);
  if (raw === null || base === null || hasUnsafeUrlChars(raw)) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  const relative = raw.startsWith(base.pathname) ? raw : `.${raw}`;
  try {
    const url = new URL(relative, base);
    return url.origin === base.origin && url.pathname.startsWith(base.pathname)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * A link the platform produced (a proposal's outcome, an activity): only an
 * http(s) address on the instance's own origin is opened; others are `null`.
 */
export function instanceLink(link: unknown, platformUrl: string): string | null {
  const safe = safeLink(link);
  const base = instanceBase(platformUrl);
  if (safe === null || base === null) return null;
  return new URL(safe).origin === base.origin ? safe : null;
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

type ProposalContent = Omit<CardProposal, "state" | "values" | "selected" | "outcome" | "notice">;

/** The fields server proposals and stored cards share. */
function readContent(raw: Json & { id: string }): ProposalContent {
  const rows = Array.isArray(raw.rows)
    ? raw.rows.flatMap((row) =>
        isObject(row) && typeof row.key === "string"
          ? [{ key: row.key, label: text(row.label) || row.key }]
          : [],
      )
    : null;
  const before =
    isObject(raw.before) && typeof raw.before.field === "string"
      ? { field: raw.before.field, value: text(raw.before.value) }
      : null;
  return {
    id: raw.id,
    action: text(raw.action),
    title: text(raw.title),
    summary: text(raw.summary),
    destructive: raw.destructive === true,
    slow: raw.slow === true,
    fields: list(raw.fields).flatMap((field) => {
      const read = readField(field);
      return read === null ? [] : [read];
    }),
    rows,
    before,
  };
}

const hasId = (raw: unknown): raw is Json & { id: string } =>
  isObject(raw) && typeof raw.id === "string" && raw.id !== "";

/**
 * A proposal from the server (`AssistantProposal`): only contract fields are
 * read. `status` gives the state, `params` the values; fields the app keeps
 * for itself (`state`, `outcome`, `values`, `selected`, `notice`) are ignored,
 * so a proposal cannot arrive already applied with a link of its choosing.
 */
export function readServerProposal(raw: unknown): CardProposal | null {
  if (!hasId(raw)) return null;
  const content = readContent(raw);
  return {
    ...content,
    state: initialState(raw.status),
    values: isObject(raw.params) ? { ...raw.params } : {},
    selected: (content.rows ?? []).map((row) => row.key),
    outcome: null,
    notice: "",
  };
}

/**
 * A card read back from the local store (a {@link CardProposal}). A stored
 * `sending` is a view left mid-request: the server's claim makes a second
 * decision safe, so the card offers it again.
 */
export function readProposal(raw: unknown): CardProposal | null {
  if (!hasId(raw)) return null;
  const content = readContent(raw);
  const known = PROPOSAL_STATES.find((state) => state === raw.state);
  const state = known === undefined ? initialState(raw.status) : known;
  const values = isObject(raw.values)
    ? { ...raw.values }
    : isObject(raw.params)
      ? { ...raw.params }
      : {};
  return {
    ...content,
    state: state === "sending" ? "pending" : state,
    values,
    selected: Array.isArray(raw.selected)
      ? strings(raw.selected)
      : (content.rows ?? []).map((row) => row.key),
    outcome: readOutcome(raw.outcome),
    notice: text(raw.notice),
  };
}

/** An activity from the server (`AssistantActivity`): contract fields only. */
export function readServerActivity(raw: unknown): CardActivity | null {
  if (!hasId(raw)) return null;
  return {
    id: raw.id,
    action: text(raw.action),
    state: text(raw.state) || "applied",
    summary: text(raw.summary),
    link: safeLink(raw.link),
    undoUntil: textOrNull(raw.undo_until),
    notice: "",
  };
}

/** An activity read back from the local store. */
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
    // Only a path on the instance; `instancePageUrl` adds the instance's
    // address and checks the result before anything opens it.
    webPath:
      path.startsWith("/") && !path.startsWith("//") && !hasUnsafeUrlChars(path) ? path : null,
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

/** Stored cards (local store). */
export function readProposals(value: unknown): CardProposal[] {
  return present(list(value).map(readProposal));
}

/** Stored activities (local store). */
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
    proposals: present(list(raw.proposals).map(readServerProposal)),
    activities: present(list(raw.activities).map(readServerActivity)),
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

/** Markdown without its marks, for a screen reader's announcement of an answer. */
export function announcementText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
