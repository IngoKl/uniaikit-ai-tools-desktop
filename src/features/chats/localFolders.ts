/**
 * Local folders in the KI-Chat: which chatbot offers them,
 * how a folder call reads in the activity log, and the text diff an
 * approval card shows. Pure, so it is easy to test.
 */
import type { TFunction } from "i18next";
import type { LocalFolder, RunEventToolRequest } from "@/api/types";
import type { LocalFolderGrant, LocalToolOutcome } from "@/platform/bridge";

/** The KI-Chat's chatbot id: the only chatbot whose turns mount local folders. */
export const KI_CHAT_ID = "generalchat-v1";

/**
 * `ask` proposes every change; `auto` runs everything the KI-Chat would ask
 * about, except that the native core still asks before a delete, an
 * overwrite or something new that would run by itself (BUG-0351).
 */
export type FolderMode = "ask" | "auto";

/** The grants as the contract's `LocalFolder` list. */
export function asLocalFolders(grants: readonly LocalFolderGrant[]): LocalFolder[] {
  return grants.map(({ grant, label, writable }) => ({ grant, label, writable }));
}

/** Codes a refused call can carry; anything else reads as `io_error`. */
const KNOWN_CODES = new Set([
  "outside_grant",
  "grant_missing",
  "read_only",
  "not_found",
  "file_exists",
  "file_changed",
  "too_large",
  "unknown_tool",
  "bad_arguments",
  "io_error",
  "upload_failed",
  "trash_unavailable",
  "not_confirmed",
]);

function count(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  return Array.isArray(value) ? value.length : 0;
}

/** The activity line for a folder call this app ran (or refused). */
export function activityLine(
  t: TFunction,
  request: RunEventToolRequest,
  outcome: LocalToolOutcome,
  folderLabel: string,
): string {
  const args = request.args;
  const name =
    outcome.path || (typeof args.path === "string" ? args.path : "") || folderLabel || "…";
  if (!outcome.ok) {
    const code =
      outcome.code !== undefined && KNOWN_CODES.has(outcome.code) ? outcome.code : "io_error";
    return t("chats.folders.activity.failed", {
      name,
      reason: t(`chats.folders.errors.${code}` as "chats.folders.errors.io_error"),
    });
  }
  switch (request.tool) {
    case "list_files":
      return t("chats.folders.activity.list", { name });
    case "read_file":
      return t("chats.folders.activity.read", { name });
    case "search_files":
      return t("chats.folders.activity.search", {
        query: typeof args.query === "string" ? args.query : "",
      });
    case "write_file":
      return t("chats.folders.activity.write", { name });
    case "move_files":
      return t("chats.folders.activity.move", { count: count(args, "moves") });
    case "copy_files":
      return t("chats.folders.activity.copy", { count: count(args, "copies") });
    case "make_folders":
      return t("chats.folders.activity.makeFolders", { count: count(args, "paths") });
    case "delete_files":
      return t("chats.folders.activity.delete", { count: count(args, "paths") });
    default:
      return t("chats.folders.activity.other", { name });
  }
}

/** A document the server renders from Markdown (`write_file` with `content_url`), or `null` for text. */
export function documentKind(path: string): "docx" | "pdf" | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pdf")) return "pdf";
  return null;
}

export type DiffLine = { kind: "same" | "added" | "removed"; text: string };

/** Above this many lines on either side the card shows no line diff. */
export const MAX_DIFF_LINES = 400;

/** A line diff (longest common subsequence); `null` when the texts are too long. */
export function lineDiff(before: string, after: string): DiffLine[] | null {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const lengths = new Array<number>(rows * cols).fill(0);
  const at = (i: number, j: number) => lengths[i * cols + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i * cols + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i] ?? "" });
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      lines.push({ kind: "removed", text: a[i] ?? "" });
      i += 1;
    } else {
      lines.push({ kind: "added", text: b[j] ?? "" });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) lines.push({ kind: "removed", text: a[i] ?? "" });
  for (; j < b.length; j += 1) lines.push({ kind: "added", text: b[j] ?? "" });
  return lines;
}

/** `[{from, to}]` pairs of a `move_files` / `copy_files` proposal, as plain strings. */
export function transferPairs(items: unknown): { from: string; to: string }[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const { from, to } = item as Record<string, unknown>;
    return typeof from === "string" && typeof to === "string" ? [{ from, to }] : [];
  });
}
