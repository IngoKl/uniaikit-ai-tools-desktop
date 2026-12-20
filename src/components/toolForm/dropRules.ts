/**
 * Which of the files a person picks or drops are taken, free of React.
 *
 * The limits come from the server: `Tool.accepts.files` or the chatbot's
 * `accepts_files` for the types and count, `upload` in the client config
 * for the size. A file that cannot be used is refused right here, with its
 * name and the reason, instead of being kept and failing at submit.
 */
import { fileExtension } from "./model";

export interface DropRules {
  extensions: readonly string[];
  maxCount: number;
  /** The largest file the platform takes, when it says. */
  maxBytes?: number | undefined;
}

export type FileRefusal =
  | { kind: "file_type"; file: string }
  | { kind: "file_too_large"; file: string; maxBytes: number }
  | { kind: "too_many_files"; file: string; max: number };

/** Identity of a picked file; the same file picked twice is kept once. */
export function fileKey(file: File): string {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

export interface Screened {
  /** The files to keep: the current ones plus what was taken. */
  files: File[];
  refused: FileRefusal[];
}

/**
 * Takes the incoming files that fit the rules, in order, and refuses the
 * rest by name. With room for one file only, the first usable file replaces
 * the current one; the others are refused as too many.
 */
export function screenFiles(
  current: readonly File[],
  incoming: Iterable<File>,
  rules: DropRules,
): Screened {
  const single = rules.maxCount === 1;
  const kept: File[] = single ? [] : [...current];
  const seen = new Set(kept.map(fileKey));
  const refused: FileRefusal[] = [];
  for (const file of incoming) {
    if (!rules.extensions.includes(fileExtension(file.name))) {
      refused.push({ kind: "file_type", file: file.name });
    } else if (rules.maxBytes !== undefined && file.size > rules.maxBytes) {
      refused.push({ kind: "file_too_large", file: file.name, maxBytes: rules.maxBytes });
    } else if (seen.has(fileKey(file))) {
      // Already there: nothing to add and nothing to refuse.
    } else if (kept.length >= rules.maxCount) {
      refused.push({ kind: "too_many_files", file: file.name, max: rules.maxCount });
    } else {
      kept.push(file);
      seen.add(fileKey(file));
    }
  }
  // Nothing usable arrived for a single slot: the current file stays.
  const files = single && kept.length === 0 ? [...current] : kept;
  return { files, refused };
}
