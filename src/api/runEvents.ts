/**
 * Reads a run's Server-Sent Events (`GET /api/v1/runs/{id}/events`).
 *
 * Contract rules this reader implements:
 * - Every frame has an `id:`. After a dropped connection the reader
 *   reconnects with `Last-Event-ID` and the server replays what was missed.
 * - The event set is open: unknown types are skipped, never an error.
 * - `done` is always last; the reader stops after it.
 * - The server closes a stream after about 120 s. A connection that lived
 *   that long and closed cleanly is resumed at once and is not a failure.
 * - A device holds only a few streams at once. A `429` (`too_many_streams`)
 *   is waited out for its `Retry-After` and counts as a failed attempt.
 *
 * A run goes on while the platform cannot be reached (Wi-Fi changes, the PC
 * slept), so the reader waits for the network as long as its caller does.
 * Only attempts the platform answered count against `maxReconnects`.
 */
import { EventSourceParserStream } from "eventsource-parser/stream";
import { ApiError, apiErrorFromResponse, CLIENT_ERROR_CODES, networkError } from "./errors";
import type { FetchLike } from "./http";
import type { RunEvent, RunEventType } from "./types";

export interface ReadRunEventsOptions {
  http: FetchLike;
  /** Absolute URL of the event stream. */
  url: string;
  signal?: AbortSignal | undefined;
  /** Resume after this event id, e.g. when reopening a run. */
  lastEventId?: string | undefined;
  /** Reconnects in a row that the platform answers without an event before giving up. */
  maxReconnects?: number;
  /** Delay before reconnect attempt `n` (1-based). */
  backoffMs?: (attempt: number) => number;
  /** Told `true` once a reconnect failed too, and `false` when the stream is open again. */
  onConnection?: (lost: boolean) => void;
  /** Delay for a `429` that names its `Retry-After` in seconds. */
  retryAfterMs?: (seconds: number) => number;
  /** Clock for tests. */
  now?: () => number;
}

const DEFAULT_MAX_RECONNECTS = 5;
const MAX_BACKOFF_MS = 30_000;
/** A clean close after at least this long is the server's time limit, not trouble. */
export const HEALTHY_CONNECTION_MS = 10_000;

export function defaultBackoffMs(attempt: number): number {
  return Math.min(500 * 2 ** (attempt - 1), MAX_BACKOFF_MS);
}

type Guard = (data: Record<string, unknown>) => boolean;

const isString = (value: unknown): value is string => typeof value === "string";
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Minimal shape checks: enough that the UI never reads a missing field. */
const GUARDS: Record<RunEventType, Guard> = {
  status: (d) => isString(d.status),
  notice: (d) => isString(d.message),
  reasoning: (d) => isString(d.text),
  delta: (d) => isString(d.text),
  activity: (d) => isString(d.text),
  result: (d) => isObject(d.result) && isString(d.result.markdown) && Array.isArray(d.result.files),
  error: (d) => isString(d.code) && isString(d.message),
  done: (d) => isString(d.status),
  tool_request: (d) =>
    isString(d.call_id) && isString(d.tool) && isString(d.grant) && isObject(d.args),
  approval_request: (d) =>
    isObject(d.proposal) &&
    isString(d.proposal.id) &&
    isString(d.proposal.summary) &&
    isString(d.proposal.tool) &&
    isObject(d.proposal.params),
  timing: (d) => Number.isFinite(d.total_ms) && Number.isFinite(d.steps),
};

function isKnownType(type: string): type is RunEventType {
  return Object.hasOwn(GUARDS, type);
}

/** Turns one SSE frame into a typed event, or null for anything to skip. */
export function parseRunEvent(eventName: string | undefined, data: string): RunEvent | null {
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(payload)) return null;
  const type = eventName ?? payload.type;
  if (!isString(type) || !isKnownType(type)) return null;
  const event = { ...payload, type };
  if (!GUARDS[type](event)) return null;
  return event as RunEvent;
}

/** Waits `ms`. With `network`, its `online` event ends the wait early; answers whether it did. */
function sleep(
  ms: number,
  signal: AbortSignal | undefined,
  network: EventTarget | undefined,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      network?.removeEventListener("online", onOnline);
    };
    const timer = setTimeout(() => {
      end();
      resolve(false);
    }, ms);
    const onOnline = () => {
      end();
      resolve(true);
    };
    const onAbort = () => {
      end();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort);
    network?.addEventListener("online", onOnline);
  });
}

function isRetryable(error: ApiError): boolean {
  return error.isNetwork || error.status === 429 || error.status >= 500;
}

/**
 * The stream's frames. Reading the body is the transport: whatever it
 * throws (a connection reset is a `TypeError`) is a dropped connection, a
 * network error that resumes with Last-Event-ID.
 */
async function* readFrames(body: NonNullable<Response["body"]>) {
  const frames = body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream());
  // Only `yield` runs in here besides the reads: the caller's code never
  // throws into this generator, and stopping early cancels the body.
  try {
    for await (const frame of frames) yield frame;
  } catch (error) {
    throw networkError(error);
  }
}

export function defaultRetryAfterMs(seconds: number): number {
  return seconds * 1000;
}

export async function* readRunEvents(options: ReadRunEventsOptions): AsyncGenerator<RunEvent> {
  const maxReconnects = options.maxReconnects ?? DEFAULT_MAX_RECONNECTS;
  const backoffMs = options.backoffMs ?? defaultBackoffMs;
  const retryAfterMs = options.retryAfterMs ?? defaultRetryAfterMs;
  let lastEventId = options.lastEventId;
  const now = options.now ?? Date.now;
  /** Attempts in a row that the platform answered, but not with an event. */
  let failures = 0;
  /** Attempts in a row that did not reach the platform. */
  let outages = 0;
  let lost = false;

  for (;;) {
    const connectedAt = now();
    let connected = false;
    try {
      const headers = new Headers({ Accept: "text/event-stream" });
      if (lastEventId !== undefined) headers.set("Last-Event-ID", lastEventId);
      const init: RequestInit = { headers, cache: "no-store" };
      if (options.signal !== undefined) init.signal = options.signal;
      const response = await options.http(new Request(options.url, init));
      if (!response.ok) throw await apiErrorFromResponse(response);
      if (response.body === null) {
        throw new ApiError({
          status: response.status,
          code: CLIENT_ERROR_CODES.invalidResponse,
          detail: "",
        });
      }
      connected = true;
      if (lost) {
        lost = false;
        options.onConnection?.(false);
      }

      for await (const frame of readFrames(response.body)) {
        if (frame.id !== undefined) lastEventId = frame.id;
        const event = parseRunEvent(frame.event, frame.data);
        if (event === null) continue;
        failures = 0;
        outages = 0;
        yield event;
        if (event.type === "done") return;
      }
      // The stream ended without `done`. After a long, healthy connection
      // this is the server's time limit: resume at once.
      if (now() - connectedAt >= HEALTHY_CONNECTION_MS) {
        failures = 0;
        outages = 0;
        continue;
      }
      throw new ApiError({ status: 0, code: CLIENT_ERROR_CODES.network, detail: "" });
    } catch (caught) {
      if (options.signal?.aborted) throw options.signal.reason;
      // The wrapped fetch maps a failed request to a network ApiError and
      // readFrames a body that breaks off mid-read. Anything else is a bug,
      // which a retry cannot fix.
      if (!(caught instanceof ApiError)) throw caught;
      // No answer, or a connection that stood for a while and broke. One that
      // ends as soon as it is made is something in between, not the network.
      const outage =
        caught.isNetwork && (!connected || now() - connectedAt >= HEALTHY_CONNECTION_MS);
      if (outage) {
        outages += 1;
      } else {
        if (!isRetryable(caught) || failures >= maxReconnects) throw caught;
        failures += 1;
      }
      if (!lost && outages + failures > 1) {
        lost = true;
        options.onConnection?.(true);
      }
      const retryAfter = caught.retryAfterSeconds;
      const delay =
        retryAfter === undefined
          ? backoffMs(outage ? outages : failures)
          : retryAfterMs(retryAfter);
      const network = outage && typeof window !== "undefined" ? window : undefined;
      // Back in the network, the first attempts follow each other quickly again.
      if (await sleep(delay, options.signal, network)) outages = 0;
    }
  }
}
