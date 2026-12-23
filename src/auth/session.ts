import {
  type Query,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import { type ApiError, isApiError } from "@/api/errors";
import type { Me } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { isBridgeError } from "@/platform/bridge";

/** Whether this device holds a grant. The server confirms it through `/me`. */
export function useHasSession() {
  const { bridge } = useServices();
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: () => bridge.auth.hasSession(),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Whether `/me` says that this person may not use the app, or not without a new sign-in. */
export function isRefusal(error: unknown): error is ApiError {
  return (
    isApiError(error) && (error.isUnauthorized || error.status === 403 || error.isClientOutdated)
  );
}

/**
 * Whether coming back to the window asks `/me` again. Not after an expired
 * sign-in with nothing loaded: only a new sign-in helps, and asking would clear
 * the error and with it the sign-in page that waits for the browser.
 */
function asksAgain({ state }: Query<Me, Error, Me, typeof queryKeys.me>): boolean {
  return state.data !== undefined || !(isApiError(state.error) && state.error.isUnauthorized);
}

/**
 * Who is signed in and what they may do. No connection is no answer: a
 * refusal stays until the platform says otherwise.
 */
export function useMe(enabled = true) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: async () => {
      try {
        return await unwrap(api.GET("/api/v1/me/"));
      } catch (error) {
        const last = queryClient.getQueryState(queryKeys.me)?.error;
        throw isRefusal(last) && !isRefusal(error) ? last : error;
      }
    },
    enabled,
    refetchOnWindowFocus: asksAgain,
    refetchOnReconnect: asksAgain,
  });
}

export function useClientConfig() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.clientConfig,
    queryFn: () => unwrap(api.GET("/api/v1/client/config/")),
    staleTime: 5 * 60_000,
  });
}

/** What the window itself shows around the app: who is signed in and the platform's settings. */
const WINDOW_DATA: unknown[] = [queryKeys.session[0], queryKeys.me[0], queryKeys.clientConfig[0]];

/** Whether a query holds what the app loaded for the person in it (`AuthGate` drops or renews it). */
export function isAppData(query: Query): boolean {
  return !WINDOW_DATA.includes(query.queryKey[0]);
}

/** Signs in through the browser. The result is `false` when the person canceled the wait. */
export function useSignIn() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      try {
        await bridge.auth.signIn();
        return true;
      } catch (error) {
        if (isBridgeError(error) && error.code === "sign_in_canceled") return false;
        throw error;
      }
    },
    onMutate: () => queryClient.setQueryData(queryKeys.signOutError, null),
    onSuccess: async (signedIn) => {
      if (!signedIn) return;
      queryClient.setQueryData(queryKeys.session, true);
      await Promise.all([
        // Reset, not only asked for again: who signed in is not known yet,
        // and a failed answer must not leave the person before in place.
        queryClient.resetQueries({ queryKey: queryKeys.me }),
        queryClient.invalidateQueries({ queryKey: queryKeys.clientConfig }),
      ]);
    },
  });
}

/** Why the last sign-out failed, or `null`. Only `useSignOut` writes it. */
export function useSignOutError(): unknown {
  return (
    useQuery({
      queryKey: queryKeys.signOutError,
      queryFn: skipToken,
      staleTime: Number.POSITIVE_INFINITY,
    }).data ?? null
  );
}

export function useSignOut() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => bridge.auth.signOut(),
    // Settled, not only succeeded: the core forgets the grant (cache, store,
    // pollers) and revokes it before it reports a failed delete in the
    // Credential Manager, so the app is signed out either way.
    onSettled: (_data, error) => {
      // The gate observes the session query, so it must stay in the cache
      // (a cleared cache leaves the gate on a detached query that nothing
      // refreshes). Mark it signed out, then drop everything else.
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== queryKeys.session[0],
      });
      queryClient.setQueryData(queryKeys.signOutError, error ?? null);
      queryClient.setQueryData(queryKeys.session, false);
      queryClient.getMutationCache().clear();
    },
  });
}
