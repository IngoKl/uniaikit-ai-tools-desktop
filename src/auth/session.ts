import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

export function useSignOut() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => bridge.auth.signOut(),
    onSuccess: () => {
      // Drop everything that belonged to the person, then re-check the session.
      queryClient.clear();
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}
