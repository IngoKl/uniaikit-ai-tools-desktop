/**
 * How much one request may carry, free of React. The server names its largest
 * request (`upload.max_request_bytes`); files and text stay 1 MiB below it, for
 * the other fields and the framing (`ClientConfig` in the contract).
 */
const REQUEST_RESERVE = 1024 * 1024;

/** The most bytes files and text have together; `undefined` when the platform names no limit. */
export function maxContentBytes(
  upload: { max_request_bytes?: number | undefined } | undefined,
): number | undefined {
  const request = upload?.max_request_bytes;
  return request === undefined ? undefined : Math.max(0, request - REQUEST_RESERVE);
}

/** What a text takes in the request (UTF-8). */
export function textBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function totalBytes(files: readonly { size: number }[]): number {
  return files.reduce((sum, file) => sum + file.size, 0);
}

/** The lower of the limits that are known. */
export function lowestLimit(...limits: (number | undefined)[]): number | undefined {
  const known = limits.filter((limit) => limit !== undefined);
  return known.length === 0 ? undefined : Math.min(...known);
}

/** Files (and text) that fit on their own but not together. */
export interface TotalTooLarge {
  kind: "total_too_large";
  maxBytes: number;
  /** Text counts toward it, so the message names it. */
  withText: boolean;
}

/** The problem of a request that is too large as a whole, or `null`. */
export function totalProblem(
  files: readonly { size: number }[],
  text: string,
  maxBytes: number | undefined,
): TotalTooLarge | null {
  if (maxBytes === undefined) return null;
  const typed = text.trim() === "" ? 0 : textBytes(text);
  return totalBytes(files) + typed > maxBytes
    ? { kind: "total_too_large", maxBytes, withText: typed > 0 }
    : null;
}
