/**
 * One error type for everything that goes wrong talking to the platform.
 *
 * The platform answers errors as `{success: false, error, detail, ...extra}`
 * (`core.http_json.api_error_response`). The UI branches on `code` and shows
 * `detail`, which the server already wrote in the person's language.
 */

/** Codes the client produces itself, when there is no server answer to read. */
export const CLIENT_ERROR_CODES = {
  network: "network_error",
  invalidResponse: "invalid_response",
  aborted: "aborted",
} as const;

export interface ApiErrorInit {
  status: number;
  code: string;
  detail: string;
  retryAfterSeconds?: number | undefined;
  extra?: Readonly<Record<string, unknown>> | undefined;
  cause?: unknown;
}

export class ApiError extends Error {
  /** HTTP status; 0 when the request never got an answer. */
  readonly status: number;
  /** Stable snake_case code from the server, or one of {@link CLIENT_ERROR_CODES}. */
  readonly code: string;
  /** Text for the person, or empty when the client must supply its own. */
  readonly detail: string;
  /** From the `Retry-After` header of a 429. */
  readonly retryAfterSeconds: number | undefined;
  /** Domain fields next to the envelope, e.g. `balance` on a 402. */
  readonly extra: Readonly<Record<string, unknown>>;

  constructor(init: ApiErrorInit) {
    super(`${init.status} ${init.code}: ${init.detail}`, { cause: init.cause });
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.detail = init.detail;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.extra = init.extra ?? {};
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isClientOutdated(): boolean {
    return this.status === 426 || this.code === "client_outdated";
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }

  get isPaymentRequired(): boolean {
    return this.status === 402;
  }

  get isNetwork(): boolean {
    return this.code === CLIENT_ERROR_CODES.network;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

/** Parses `Retry-After` as delay-seconds or an HTTP date (RFC 9110 §10.2.3). */
export function parseRetryAfter(
  header: string | null,
  now: number = Date.now(),
): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ENVELOPE_KEYS = new Set(["success", "error", "detail"]);

/** Builds an {@link ApiError} from a failed response. Reads the body once. */
export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  const retryAfterSeconds = parseRetryAfter(response.headers.get("Retry-After"));
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  if (isRecord(body) && typeof body.error === "string") {
    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      if (!ENVELOPE_KEYS.has(key)) extra[key] = value;
    }
    return new ApiError({
      status: response.status,
      code: body.error,
      detail: typeof body.detail === "string" ? body.detail : "",
      retryAfterSeconds,
      extra,
    });
  }

  return new ApiError({
    status: response.status,
    code: response.status >= 500 ? "server_error" : CLIENT_ERROR_CODES.invalidResponse,
    detail: "",
    retryAfterSeconds,
  });
}

export function networkError(cause: unknown): ApiError {
  return new ApiError({ status: 0, code: CLIENT_ERROR_CODES.network, detail: "", cause });
}
