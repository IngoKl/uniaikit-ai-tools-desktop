/**
 * Reading a block of a step through the contract's types (`CourseBlock`, one
 * schema per `kind`; a quiz's `data` one per `subtype`) and the verdict
 * extras the contract leaves open (`CourseVerdict`). The platform sends what
 * its web player receives, never an answer key. The schemas carry no
 * discriminator keyword and the open fallbacks (`CourseOtherBlock`,
 * `CourseQuizOtherData`) share the discriminating field's type, so the
 * guards here narrow on `kind` and `subtype`; a kind or subtype the app has
 * not met stays what it is and falls back to „Im Browser öffnen“ (open sets:
 * AGENTS.md).
 *
 * Nothing here grades or decides: it only turns the wire's objects into what
 * the views render and builds the `answer` the web player sends.
 */
import type {
  CourseAnswer,
  CourseBlock,
  CourseQuizData,
  CourseQuizGap,
  CourseVerdict,
} from "@/api/types";

/** The kinds the contract describes; any other kind is a `CourseOtherBlock`. */
type KnownKind =
  | "text"
  | "image"
  | "video"
  | "callout"
  | "quiz"
  | "choice"
  | "essay"
  | "flashcards";

/** The block schema of one kind. */
export type CourseBlockOf<K extends KnownKind> = Extract<CourseBlock, { kind: K }>;

/** Whether the block is of a kind the contract describes, and narrows it to that kind's schema. */
export function isBlockKind<K extends KnownKind>(
  block: CourseBlock,
  kind: K,
): block is CourseBlockOf<K> {
  return block.kind === kind;
}

type QuizSubtype = "single" | "multiple" | "true_false" | "text_entry" | "ordering" | "cloze";

/** Whether a quiz's data is of a subtype the contract describes, and narrows it to that subtype's schema. */
function isSubtype<S extends QuizSubtype>(
  data: CourseQuizData,
  subtype: S,
): data is Extract<CourseQuizData, { subtype: S }> {
  return data.subtype === subtype;
}

export interface Entry {
  id: string;
  text: string;
}

/** What `data` says of a quiz, by its subtype; null for a subtype the app does not know. */
export type QuizModel =
  | { subtype: "single"; prompt: string; options: Entry[]; maxAttempts: number }
  | { subtype: "multiple"; prompt: string; options: Entry[]; maxAttempts: number }
  | { subtype: "true_false"; prompt: string; maxAttempts: number }
  | { subtype: "text_entry"; prompt: string; maxAttempts: number }
  | { subtype: "ordering"; prompt: string; items: Entry[]; maxAttempts: number }
  | { subtype: "cloze"; prompt: string; parts: ClozePart[]; maxAttempts: number };

export type ClozePart =
  | { kind: "text"; text: string }
  | { kind: "gap"; id: string; options: string[]; number: number };

/** How the platform writes a gap in a cloze text: `{{luecke-1}}`. */
const GAP = /\{\{([a-z0-9][a-z0-9_-]*)\}\}/g;

/**
 * The model of a quiz question. A subtype the contract does not describe, a
 * choice without options, an ordering without items and a cloze without a
 * gap are not answerable here: null, and the block opens in the browser.
 */
export function parseQuiz(data: CourseQuizData): QuizModel | null {
  const { prompt } = data;
  const maxAttempts = data.max_attempts;
  if (isSubtype(data, "single") || isSubtype(data, "multiple")) {
    return data.options.length === 0
      ? null
      : { subtype: data.subtype, prompt, options: data.options, maxAttempts };
  }
  if (isSubtype(data, "true_false") || isSubtype(data, "text_entry")) {
    return { subtype: data.subtype, prompt, maxAttempts };
  }
  if (isSubtype(data, "ordering")) {
    return data.items.length === 0
      ? null
      : { subtype: "ordering", prompt, items: data.items, maxAttempts };
  }
  if (isSubtype(data, "cloze")) {
    const parts = clozeParts(data.text, data.gaps);
    return parts.some((part) => part.kind === "gap")
      ? { subtype: "cloze", prompt, parts, maxAttempts }
      : null;
  }
  return null;
}

/** A cloze text cut at its gaps; a gap the payload does not list gets no choices. */
export function clozeParts(source: string, gaps: readonly CourseQuizGap[]): ClozePart[] {
  const options = new Map(gaps.map((gap) => [gap.id, gap.options]));
  const parts: ClozePart[] = [];
  let last = 0;
  let number = 0;
  for (const match of source.matchAll(GAP)) {
    const id = match[1];
    if (id === undefined) continue;
    if (match.index > last) parts.push({ kind: "text", text: source.slice(last, match.index) });
    number += 1;
    parts.push({ kind: "gap", id, options: options.get(id) ?? [], number });
    last = match.index + match[0].length;
  }
  if (last < source.length) parts.push({ kind: "text", text: source.slice(last) });
  return parts;
}

/** Whether the person has given an answer that is worth sending (the server still grades). */
export function hasAnswer(model: QuizModel, answer: CourseAnswer | undefined): boolean {
  switch (model.subtype) {
    case "single":
      return typeof answer === "string" && answer !== "";
    case "multiple":
      return Array.isArray(answer) && answer.length > 0;
    case "true_false":
      return typeof answer === "boolean";
    case "text_entry":
      return typeof answer === "string" && answer.trim() !== "";
    case "ordering":
      return Array.isArray(answer) && answer.length === model.items.length;
    case "cloze": {
      if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return false;
      const given: Record<string, string> = answer;
      return model.parts.some(
        (part) => part.kind === "gap" && (given[part.id] ?? "").trim() !== "",
      );
    }
  }
}

/** Whether every id is one of the entries'. */
function areKnown(entries: readonly { id: string }[], ids: readonly string[]): boolean {
  return ids.every((id) => entries.some((entry) => entry.id === id));
}

/**
 * The stored answer (the platform's or a draft on this PC), when it fits this
 * quiz: it has the shape the subtype sends (`CourseAnswer` is the union of
 * every kind's) and names only options, items and gaps the quiz has; a newer
 * version of the course may have others. Else nothing is prefilled.
 */
export function storedQuizAnswer(
  model: QuizModel,
  stored: CourseAnswer | null | undefined,
): CourseAnswer | undefined {
  if (stored === null || stored === undefined) return undefined;
  switch (model.subtype) {
    case "single":
      return typeof stored === "string" && areKnown(model.options, [stored]) ? stored : undefined;
    case "text_entry":
      return typeof stored === "string" ? stored : undefined;
    case "multiple":
      return Array.isArray(stored) && areKnown(model.options, stored) ? stored : undefined;
    case "ordering":
      return Array.isArray(stored) &&
        stored.length === model.items.length &&
        areKnown(model.items, stored)
        ? stored
        : undefined;
    case "true_false":
      return typeof stored === "boolean" ? stored : undefined;
    case "cloze": {
      const gaps = model.parts.filter((part) => part.kind === "gap");
      return typeof stored === "object" &&
        !Array.isArray(stored) &&
        areKnown(gaps, Object.keys(stored))
        ? stored
        : undefined;
    }
  }
}

export function wordCount(value: string): number {
  const trimmed = value.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

export type CalloutTone = "info" | "tip" | "warning" | "important";

/** `CourseCalloutData.tone` is an open set; one the app does not know reads as `info`. */
export function calloutTone(tone: string | undefined): CalloutTone {
  return tone === "tip" || tone === "warning" || tone === "important" ? tone : "info";
}

/**
 * The file id at the end of a `media_url` or `cover_url`
 * (`/api/v1/courses/{course_id}/media/{asset_id}`), for `getCourseMedia`.
 */
const ASSET_ID = /\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

export function assetIdFromUrl(url: string | null | undefined): string | null {
  if (url === null || url === undefined) return null;
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  return ASSET_ID.exec(path)?.[1] ?? null;
}

type Loose = Record<string, unknown>;

function isLoose(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A verdict's open extras, read defensively (the contract leaves them open). */
export interface VerdictView {
  score: number | null;
  maxScore: number | null;
  passed: boolean | null;
  feedback: string;
  /** A quiz: whether the answer was right. */
  correct: boolean | null;
  explanation: string;
  /** The right answer as lines, once no attempt follows. */
  solution: string[];
  /** Feedback per picked option, by option id. */
  optionFeedback: Record<string, string>;
  /** A partly right multiple-choice answer: for each picked option, whether it belongs to the answer. */
  optionMarks: Record<string, boolean>;
  /** A cloze: which gaps were right, by gap id. */
  gaps: Record<string, boolean>;
  attempts: number | null;
  /** Attempts still open; null for unlimited or unknown. */
  attemptsLeft: number | null;
  /** An essay: `pending` while Lehrende still grade it. */
  status: string;
  statusLabel: string;
  criteria: { label: string; levelLabel: string; justification: string }[];
  /** False when nothing was stored (a run without sign-in). */
  stored: boolean;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readVerdict(verdict: CourseVerdict): VerdictView {
  const loose = verdict as Loose;
  const optionFeedback: Record<string, string> = {};
  if (isLoose(loose.option_feedback)) {
    for (const [key, value] of Object.entries(loose.option_feedback)) {
      if (typeof value === "string" && value.trim() !== "") optionFeedback[key] = value;
    }
  }
  const optionMarks: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(verdict.option_marks ?? {})) {
    if (typeof value === "boolean") optionMarks[key] = value;
  }
  const gaps: Record<string, boolean> = {};
  if (isLoose(loose.gaps)) {
    for (const [key, value] of Object.entries(loose.gaps)) {
      if (typeof value === "boolean") gaps[key] = value;
    }
  }
  const criteria = Array.isArray(loose.criteria)
    ? loose.criteria.flatMap((each) =>
        isLoose(each)
          ? [
              {
                label: text(each.label),
                levelLabel: text(each.level_label),
                justification: text(each.justification),
              },
            ]
          : [],
      )
    : [];
  return {
    score: numberOrNull(verdict.score),
    maxScore: numberOrNull(verdict.max_score),
    passed: typeof verdict.passed === "boolean" ? verdict.passed : null,
    feedback: text(verdict.feedback),
    correct: typeof loose.correct === "boolean" ? loose.correct : null,
    explanation: text(loose.explanation),
    solution: Array.isArray(loose.solution)
      ? loose.solution.filter((each): each is string => typeof each === "string")
      : [],
    optionFeedback,
    optionMarks,
    gaps,
    attempts: numberOrNull(loose.attempts),
    attemptsLeft: numberOrNull(loose.attempts_left),
    status: text(loose.status),
    statusLabel: text(loose.status_label),
    criteria,
    stored: loose.stored !== false,
  };
}

/** The ids a `409 course_step_pending` names (`pending`, `failed`, `waiting`). */
export interface PendingBlocks {
  pending: ReadonlySet<string>;
  failed: ReadonlySet<string>;
  waiting: ReadonlySet<string>;
}

function ids(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [],
  );
}

export function readPending(extra: Readonly<Record<string, unknown>>): PendingBlocks {
  return { pending: ids(extra.pending), failed: ids(extra.failed), waiting: ids(extra.waiting) };
}

/** A number as a percentage in the person's language; the platform sends a share from 0 to 1. */
export function formatShare(share: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(
    share,
  );
}

/**
 * Whether a quiz answer is partly right, as the web player words it: not
 * right, but some points. A partly right multiple-choice answer also says
 * which picked options belong (`optionMarks`).
 */
export function isPartlyRight(verdict: VerdictView): boolean {
  return verdict.correct !== true && verdict.score !== null && verdict.score > 0;
}

/** The picked options that belong to the answer and those that do not, in the quiz's own order. */
export function splitOptionMarks(
  options: readonly Entry[],
  marks: Readonly<Record<string, boolean>>,
): { right: string[]; wrong: string[] } {
  const right: string[] = [];
  const wrong: string[] = [];
  for (const option of options) {
    const belongs = marks[option.id];
    if (belongs === undefined) continue;
    (belongs ? right : wrong).push(option.text);
  }
  return { right, wrong };
}
