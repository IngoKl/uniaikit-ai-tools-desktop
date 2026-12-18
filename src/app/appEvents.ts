/**
 * What the native core tells the UI outside a request: the unread inbox
 * count from its background poller, and a clicked toast or tray entry that
 * asks to open a view. Plus the local store's settings.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { STORE_KEYS } from "@/platform/bridge";
import { queryKeys } from "./queryClient";
import { useServices } from "./services";

/** The unread inbox count; `null` while unknown or the inbox is off. */
export function useUnreadCount(): number | null {
  const { bridge } = useServices();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const stop = bridge.events.onUnreadCount(setCount);
    // The poller may have counted before this view listened.
    void bridge.events
      .unreadCount()
      .then((known) => {
        if (live && known !== null) setCount((current) => current ?? known);
      })
      .catch(() => {});
    return () => {
      live = false;
      stop();
    };
  }, [bridge]);
  return count;
}

/** Follows the routes the core asks for (a clicked toast or tray entry). */
export function useNavigateEvents(): void {
  const { bridge } = useServices();
  const router = useRouter();
  useEffect(
    () => bridge.events.onNavigate((route) => router.history.push(route)),
    [bridge, router],
  );
}

/**
 * A value of the local store with its default; `parse` drops a malformed
 * one. After a failed write the value is read again: the core may have
 * kept it and refused only what follows from it (`shortcut_taken`).
 */
export function useLocalSetting<T>(key: string, parse: (raw: unknown) => T) {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.localStore(key);
  const query = useQuery({
    queryKey,
    queryFn: async () => parse(await bridge.store.get(key)),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const mutation = useMutation({
    mutationFn: (value: T) => bridge.store.set(key, value),
    onSuccess: (_, value) => queryClient.setQueryData(queryKey, value),
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  return { query, mutation };
}

/** Whether Windows toasts are on (the local switch „Benachrichtigungen“; default on). */
export function useNotificationsSetting() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const key = queryKeys.localStore(STORE_KEYS.notifications);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await bridge.store.get(STORE_KEYS.notifications)) !== false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const mutation = useMutation({
    mutationFn: (on: boolean) => bridge.store.set(STORE_KEYS.notifications, on),
    onSuccess: (_, on) => queryClient.setQueryData(key, on),
  });
  return { query, mutation };
}
