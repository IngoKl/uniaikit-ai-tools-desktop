/**
 * Data for the Nib view (tag `assistants`): the profile and
 * its settings, the memories, and the transcript the client keeps in the
 * local store.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { unwrap } from "@/api/client";
import type { NibMemoryList, NibProfile, NibSettingsUpdate } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import {
  type NibMessage,
  pruneTranscript,
  readTranscript,
  storedTranscript,
  TRANSCRIPT_KEY,
} from "./transcript";

/** `SETTING_KEY` in `src-tauri/src/nib_pet.rs`: Nib on the desktop, off unless turned on. */
export const NIB_PET_KEY = "settings.nib_pet";
/** `WANDER_KEY` in `src-tauri/src/nib_pet.rs`: whether Nib walks now and then, on unless turned off. */
export const NIB_PET_WANDER_KEY = "settings.nib_pet_wander";
/** `REMINDERS_KEY` in `src-tauri/src/nib_pet.rs`: appointments, due flashcards and course deadlines are announced, off unless turned on. */
export const NIB_PET_REMINDERS_KEY = "settings.nib_pet_reminders";
/** `REMINDER_MINUTES_KEY` in `src-tauri/src/nib_pet.rs`: how many minutes before. */
export const NIB_PET_REMINDER_MINUTES_KEY = "settings.nib_pet_reminder_minutes";
/** `REMINDER_MINUTES` and `REMINDER_MINUTES_DEFAULT` in `src-tauri/src/nib_pet.rs`. */
export const NIB_PET_REMINDER_MINUTES = [5, 10, 15, 30] as const;
export const NIB_PET_REMINDER_MINUTES_DEFAULT = 10;

export function useNibProfile() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.nibProfile,
    queryFn: async () => (await unwrap(api.GET("/api/v1/assistants/nib/"))).nib,
  });
}

export function useUpdateNibSettings() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (change: NibSettingsUpdate) =>
      (await unwrap(api.PATCH("/api/v1/assistants/nib/settings/", { body: change }))).nib,
    onSuccess: (profile: NibProfile, change) => {
      queryClient.setQueryData(queryKeys.nibProfile, profile);
      // The rail's entry follows `features.nib`, which includes the person's switch.
      if (change.nib_enabled !== undefined) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.clientConfig });
      }
    },
  });
}

export function useNibMemories() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.nibMemories,
    queryFn: () => unwrap(api.GET("/api/v1/assistants/nib/memories/")),
  });
}

/** Confirm, delete one, delete all: each answers the list after the change. */
export function useNibMemoryActions() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const keep = (list: NibMemoryList) => queryClient.setQueryData(queryKeys.nibMemories, list);
  const confirm = useMutation({
    mutationFn: (memoryId: string) =>
      unwrap(
        api.POST("/api/v1/assistants/nib/memories/{memory_id}/confirm/", {
          params: { path: { memory_id: memoryId } },
        }),
      ),
    onSuccess: keep,
  });
  const remove = useMutation({
    mutationFn: (memoryId: string) =>
      unwrap(
        api.POST("/api/v1/assistants/nib/memories/{memory_id}/delete/", {
          params: { path: { memory_id: memoryId } },
        }),
      ),
    onSuccess: keep,
  });
  const removeAll = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/assistants/nib/memories/delete-all/")),
    onSuccess: keep,
  });
  return { confirm, remove, removeAll };
}

/**
 * The transcript: read from the local store when the chat first opens
 * (`open`), then kept here and written back after every change. A failed
 * write costs only persistence; `saveFailed` says so. A failed read is
 * different: what is stored is unknown, so nothing is written (it would
 * overwrite the stored conversation) and `messages` stays `null` until
 * `retry` succeeds or the chat opens again.
 */
export function useNibTranscript(open: boolean) {
  const { bridge } = useServices();
  const stored = useQuery({
    queryKey: queryKeys.localStore(TRANSCRIPT_KEY),
    queryFn: async () => {
      const read = readTranscript(await bridge.store.get(TRANSCRIPT_KEY));
      const kept = pruneTranscript(read);
      // What aged out is deleted now, not only hidden; failing to write it is no reason to fail the read.
      if (kept.length < read.length) {
        await bridge.store.set(TRANSCRIPT_KEY, storedTranscript(kept)).catch(() => {});
      }
      return kept;
    },
    enabled: open,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const [messages, setMessages] = useState<NibMessage[] | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const latest = useRef<NibMessage[]>([]);
  const loaded = useRef(false);

  useEffect(() => {
    if (messages === null && stored.data !== undefined) {
      latest.current = stored.data;
      loaded.current = true;
      setMessages(stored.data);
    }
  }, [messages, stored.data]);

  /** Changes the transcript; `change` gets the newest messages. Ignored until it was read. */
  const update = useCallback(
    (change: (current: NibMessage[]) => NibMessage[]) => {
      if (!loaded.current) return;
      const next = pruneTranscript(change(latest.current));
      latest.current = next;
      setMessages(next);
      bridge.store.set(TRANSCRIPT_KEY, storedTranscript(next)).then(
        () => setSaveFailed(false),
        () => setSaveFailed(true),
      );
    },
    [bridge],
  );

  // What aged out since the chat was last open is deleted when it opens again.
  useEffect(() => {
    if (open && pruneTranscript(latest.current).length < latest.current.length) {
      update((current) => current);
    }
  }, [open, update]);

  const { refetch } = stored;
  const retry = useCallback(() => void refetch(), [refetch]);

  return {
    /** `null` until the store answered, and while reading it failed. */
    messages,
    loadFailed: messages === null && stored.isError,
    loadError: stored.error,
    retrying: stored.isFetching,
    retry,
    saveFailed,
    update,
  };
}

/**
 * A switch of Nib on the desktop: a setting of this PC (local store,
 * docs/architecture.md#local-data); `fallback` while it was never set.
 */
/** The reminders' lead time on this PC; an unknown stored value counts as the default. */
export function useNibPetReminderMinutes() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const key = NIB_PET_REMINDER_MINUTES_KEY;
  const queryKey = queryKeys.localStore(key);
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const stored = await bridge.store.get(key);
      return (NIB_PET_REMINDER_MINUTES as readonly unknown[]).includes(stored)
        ? (stored as number)
        : NIB_PET_REMINDER_MINUTES_DEFAULT;
    },
  });
  const mutation = useMutation({
    mutationFn: (minutes: number) => bridge.store.set(key, minutes),
    onSuccess: (_, minutes) => queryClient.setQueryData(queryKey, minutes),
  });
  return {
    minutes: query.data ?? NIB_PET_REMINDER_MINUTES_DEFAULT,
    ready: query.isSuccess,
    mutation,
  };
}

export function useNibPetSetting(key: string, fallback: boolean) {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.localStore(key);
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const stored = await bridge.store.get(key);
      return typeof stored === "boolean" ? stored : fallback;
    },
  });
  const mutation = useMutation({
    mutationFn: (value: boolean) => bridge.store.set(key, value),
    onSuccess: (_, value) => queryClient.setQueryData(queryKey, value),
  });
  return { on: query.data === true, ready: query.isSuccess, mutation };
}
