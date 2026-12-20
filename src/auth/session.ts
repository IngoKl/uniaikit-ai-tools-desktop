import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";

/** Whether this device holds a grant. The server confirms it through `/me`. */
export function useHasSession() {
  const { bridge } = useServices();
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: () => bridge.auth.hasSession(),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useMe(enabled = true) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: () => unwrap(api.GET("/api/v1/me/")),
    enabled,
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

export function useSignIn() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => bridge.auth.signIn(),
    onMutate: () => queryClient.setQueryData(queryKeys.signOutError, null),
    onSuccess: () => queryClient.invalidateQueries(),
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
