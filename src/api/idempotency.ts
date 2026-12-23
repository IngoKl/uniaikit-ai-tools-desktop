/**
 * A request that must count once keeps its `Idempotency-Key` until the
 * platform has answered it, so pressing again after a lost answer repeats
 * the request instead of sending a second one. Only such a repeat gets the
 * two answers read here.
 */
import { isApiError } from "./errors";

/** The platform keeps the request as it first came, and this one says something else. */
export function isAlreadyRecorded(error: unknown): boolean {
  return isApiError(error) && error.code === "idempotency_key_reused";
}

/** The platform still works on the request whose answer was lost. */
function isAtWork(error: unknown): boolean {
  return isApiError(error) && error.code === "idempotency_in_progress";
}

/**
 * For `useMutation`: asks again while the first request is at work, because
 * only its answer says whether it counts.
 */
export const retryWhileAtWork = {
  retry: (failureCount: number, error: unknown) => failureCount < 3 && isAtWork(error),
  retryDelay: 500,
};
