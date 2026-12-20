/**
 * Reading a block's open `data` and the verdict extras the contract leaves
 * open (`CourseBlock.data`, `CourseVerdict`). The platform sends what its web
 * player receives, never an answer key; every reader here takes `unknown`,
 * keeps what has the expected shape and drops the rest, so a field the
 * platform adds later never breaks a step. A block the app cannot read falls
 * back to „Im Browser öffnen“ (open sets: AGENTS.md).
 *
 * Nothing here grades or decides: it only turns the wire's loose objects into
 * what the views render and builds the `answer` the web player sends.
 */
import type { CourseBlock, CourseVerdict } from "@/api/types";

type Loose = Record<string, unknown>;

function isLoose(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export interface Entry {
  id: string;
  text: string;
}

function entries(value: unknown, textKey = "text"): Entry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each): Entry[] => {
    if (!isLoose(each) || typeof each.id !== "string" || each.id === "") return [];
    return [{ id: each.id, text: text(each[textKey]) }];
  });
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

export function parseQuiz(data: Loose): QuizModel | null {
  const prompt = text(data.prompt);
  const maxAttempts = count(data.max_attempts);
  switch (data.subtype) {
    case "single":
    case "multiple": {
      const options = entries(data.options);
      return options.length === 0 ? null : { subtype: data.subtype, prompt, options, maxAttempts };
    }
    case "true_false":
    case "text_entry":
      return { subtype: data.subtype, prompt, maxAttempts };
    case "ordering": {
      const items = entries(data.items);
      return items.length === 0 ? null : { subtype: "ordering", prompt, items, maxAttempts };
    }
    case "cloze": {
      const parts = clozeParts(text(data.text), data.gaps);
      return parts.some((part) => part.kind === "gap")
        ? { subtype: "cloze", prompt, parts, maxAttempts }
        : null;
    }
    default:
      return null;
  }
}

/** A cloze text cut at its gaps; a gap the payload does not list gets no choices. */
export function clozeParts(source: string, gaps: unknown): ClozePart[] {
  const options = new Map<string, string[]>();
  if (Array.isArray(gaps)) {
    for (const gap of gaps) {
      if (!isLoose(gap) || typeof gap.id !== "string") continue;
      const list = Array.isArray(gap.options)
        ? gap.options.filter((each): each is string => typeof each === "string")
        : [];
      options.set(gap.id, list);
    }
  }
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

/** The answer a quiz sends, as the web player sends it. */
export type QuizAnswer = string | string[] | boolean | Record<string, string>;

/** Whether the person has given an answer that is worth sending (the server still grades). */
export function hasAnswer(model: QuizModel, answer: QuizAnswer | undefined): boolean {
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
      const given = answer as Record<string, string>;
      return model.parts.some(
        (part) => part.kind === "gap" && (given[part.id] ?? "").trim() !== "",
      );
    }
  }
}

/** The stored answer, when it has the shape this quiz sends; else nothing is prefilled. */
export function storedQuizAnswer(model: QuizModel, stored: unknown): QuizAnswer | undefined {
  switch (model.subtype) {
    case "single":
    case "text_entry":
      return typeof stored === "string" ? stored : undefined;
    case "multiple":
    case "ordering":
      return Array.isArray(stored) && stored.every((each) => typeof each === "string")
        ? (stored as string[])
        : undefined;
    case "true_false":
      return typeof stored === "boolean" ? stored : undefined;
    case "cloze": {
      if (!isLoose(stored)) return undefined;
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(stored)) {
        if (typeof value === "string") result[key] = value;
      }
      return result;
    }
  }
}

export interface ChoiceModel {
  prompt: string;
  options: { id: string; label: string; description: string }[];
}

export function parseChoice(data: Loose): ChoiceModel | null {
  const options = Array.isArray(data.options)
    ? data.options.flatMap((each) =>
        isLoose(each) && typeof each.id === "string" && each.id !== ""
          ? [{ id: each.id, label: text(each.label), description: text(each.description) }]
          : [],
      )
    : [];
  return options.length === 0 ? null : { prompt: text(data.prompt), options };
}

export interface EssayModel {
  prompt: string;
  minWords: number;
  maxWords: number;
  /** The grading grid, where the author shows it. */
  rubric: string;
}

export function parseEssay(data: Loose): EssayModel {
  return {
    prompt: text(data.prompt),
    minWords: count(data.min_words),
    maxWords: count(data.max_words),
    rubric: text(data.rubric_markdown),
  };
}

export function wordCount(value: string): number {
  const trimmed = value.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

export type CalloutTone = "info" | "tip" | "warning" | "important";

export function parseCallout(data: Loose): { tone: CalloutTone; title: string; markdown: string } {
  const tone =
    data.tone === "tip" || data.tone === "warning" || data.tone === "important"
      ? data.tone
      : "info";
  return { tone, title: text(data.title), markdown: text(data.markdown) };
}

export function parseImage(data: Loose): { alt: string; caption: string; decorative: boolean } {
  return {
    alt: text(data.alt),
    caption: text(data.caption),
    decorative: data.decorative === true,
  };
}

export function parseVideo(data: Loose): { title: string; url: string; transcript: string } {
  return { title: text(data.title), url: text(data.url), transcript: text(data.transcript) };
}

/** The `data` object of a block (always an object on the wire; guarded for a bad one). */
export function blockData(block: CourseBlock): Loose {
  return isLoose(block.data) ? block.data : {};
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

/** A verdict's open extras, read defensively. */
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
