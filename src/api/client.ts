/**
 * Typed platform client, generated from the contract.
 *
 * `openapi-fetch` checks paths, parameters and bodies against
 * `generated/schema.ts` at compile time. {@link unwrap} turns its
 * `{data, error}` result into a value or a thrown {@link ApiError}, so the
 * rest of the app (TanStack Query) works with plain promises.
 */
import createClient, { type Client } from "openapi-fetch";
import { ApiError, apiErrorFromResponse, CLIENT_ERROR_CODES } from "./errors";
import type { paths as ApiPaths } from "./generated/schema";
import type { FetchLike } from "./http";

export type ApiClient = Client<ApiPaths>;

export function createApiClient(baseUrl: string, http: FetchLike): ApiClient {
  return createClient<ApiPaths>({ baseUrl, fetch: http });
}

interface FetchResult<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/**
 * Returns `data` of a successful call, or throws an {@link ApiError} built from
 * the response. openapi-fetch has already parsed the error body, so it is
 * rebuilt into a fresh response for the shared parser.
 */
export async function unwrap<T>(call: Promise<FetchResult<T>>): Promise<T> {
  const { data, error, response } = await call;
  if (response.ok && data !== undefined) return data;
  if (response.ok) {
    throw new ApiError({
      status: response.status,
      code: CLIENT_ERROR_CODES.invalidResponse,
      detail: "",
    });
  }
  const body = error === undefined ? null : JSON.stringify(error);
  return Promise.reject(
    await apiErrorFromResponse(
      new Response(body, { status: response.status, headers: response.headers }),
    ),
  );
}
