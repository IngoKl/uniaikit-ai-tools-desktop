/**
 * The one `fetch` every platform request goes through.
 *
 * It adds the headers the contract asks for (bearer token, client identity,
 * language), turns network failures into {@link ApiError}, the token's own
 * included, and on a 401 refreshes the token once and retries.
 *
 * Refresh is single-flight (contract: „Tokens“): the server keeps no grace
 * period, so two refreshes with the same refresh token count as reuse and
 * revoke the device. Concurrent 401s share one refresh, and a request that
 * failed with an old token simply retries with the newer one.
 *
 * The underlying `fetch` comes from the platform bridge: Tauri's HTTP
 * plugin in the app, `window.fetch` in the browser dev build and in tests.
 */
import { isBridgeError } from "@/platform/bridge";
import { ApiError, networkError } from "./errors";

export type FetchLike = (input: Request) => Promise<Response>;

export interface TokenSource {
  /** The current access token, or null when signed out. */
  getAccessToken(): Promise<string | null>;
  /**
   * Called after a 401. Refreshes and returns a new token, or null when the
   * person has to sign in again.
   */
  refreshAccessToken(): Promise<string | null>;
}

export interface HttpOptions {
  fetch: FetchLike;
  tokens: TokenSource;
  /** Value of `X-UniAiKit-Client`. */
  clientHeader: string;
  /** `de` or `en`; read per request so a language switch applies at once. */
  getLocale: () => string;
}

function withHeaders(request: Request, token: string | null, options: HttpOptions): Request {
  const headers = new Headers(request.headers);
  headers.set("X-UniAiKit-Client", options.clientHeader);
  headers.set("Accept-Language", options.getLocale());
  if (token !== null) headers.set("Authorization", `Bearer ${token}`);
  return new Request(request, { headers });
}

/**
 * Getting a token can take a request of its own (the core refreshes it), which
 * fails like any other. The app words, retries and resumes only
 * {@link ApiError}s; a failing credential store stays the bridge's error.
 */
function tokenError(error: unknown): unknown {
  if (!isBridgeError(error)) return error;
  if (error.code === "network_error") return networkError(error);
  // The token endpoint answered, but not with a token: the server has trouble.
  if (error.code === "invalid_response") {
    return new ApiError({ status: 503, code: "server_error", detail: "", cause: error });
  }
  return error;
}

function withApiErrors(tokens: TokenSource): TokenSource {
  const rethrow = (error: unknown): never => {
    throw tokenError(error);
  };
  return {
    getAccessToken: () => tokens.getAccessToken().catch(rethrow),
    refreshAccessToken: () => tokens.refreshAccessToken().catch(rethrow),
  };
}

async function send(fetchImpl: FetchLike, request: Request): Promise<Response> {
  try {
    return await fetchImpl(request);
  } catch (error) {
    if (request.signal.aborted) throw error;
    throw networkError(error);
  }
}

export function createHttp(options: HttpOptions): FetchLike {
  const tokens = withApiErrors(options.tokens);
  let refreshing: Promise<string | null> | null = null;

  const refreshOnce = (): Promise<string | null> => {
    refreshing ??= tokens.refreshAccessToken().finally(() => {
      refreshing = null;
    });
    return refreshing;
  };

  /** A token newer than the one that just failed, refreshing only if there is none. */
  const newerToken = async (failed: string): Promise<string | null> => {
    if (refreshing !== null) return refreshing;
    const current = await tokens.getAccessToken();
    if (current !== null && current !== failed) return current;
    return refreshOnce();
  };

  return async (input: Request) => {
    // Keep an untouched copy: a request body can be read only once.
    const retryCopy = input.clone();
    const token = await (refreshing ?? tokens.getAccessToken());
    const response = await send(options.fetch, withHeaders(input, token, options));
    if (response.status !== 401 || token === null) return response;

    const next = await newerToken(token);
    if (next === null) return response;
    return send(options.fetch, withHeaders(retryCopy, next, options));
  };
}

/** Builds the `X-UniAiKit-Client` value, e.g. `desktop/1.0.0 (windows 10.0.26100; caps=)`. */
export function clientHeaderValue(
  appVersion: string,
  os: string,
  capabilities: readonly string[] = [],
): string {
  return `desktop/${appVersion} (${os}; caps=${capabilities.join(",")})`;
}
