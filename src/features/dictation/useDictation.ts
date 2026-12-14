/**
 * Dictation's state in the UI: the core's settings and models (TanStack
 * Query over the bridge), its state, status and download events. The core
 * fetches the platform's dictation settings and model catalog itself; the
 * UI only reads the result and names models by id.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useServices } from "@/app/services";
import type {
  DictationModelProgress,
  DictationSettings,
  DictationState,
  DictationStatus,
} from "@/platform/dictation";

export const dictationKeys = {
  state: ["dictation", "state"] as const,
  microphones: ["dictation", "microphones"] as const,
};

/**
 * Keeps the cached state in step with the core: it announces a new state
 * whenever the platform's settings arrive or are cleared (sign-out).
 */
export function useDictationActivation(): void {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  useEffect(
    () => bridge.dictation.onState((state) => queryClient.setQueryData(dictationKeys.state, state)),
    [bridge, queryClient],
  );
}

/**
 * The settings view opened: ask the core to fetch the platform's settings
 * now rather than wait for its next poll.
 */
export function useRefreshDictationConfig(): void {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  useEffect(() => {
    let live = true;
    bridge.dictation
      .refreshConfig()
      .then((state) => {
        if (live) queryClient.setQueryData(dictationKeys.state, state);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [bridge, queryClient]);
}

export function useDictationState() {
  const { bridge } = useServices();
  return useQuery({ queryKey: dictationKeys.state, queryFn: () => bridge.dictation.state() });
}

export function useMicrophones(enabled: boolean) {
  const { bridge } = useServices();
  return useQuery({
    queryKey: dictationKeys.microphones,
    queryFn: () => bridge.dictation.microphones(),
    enabled,
  });
}

/** Saves settings; the core answers with the new state. */
export function useSaveDictationSettings() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: DictationSettings) => bridge.dictation.setSettings(settings),
    onSuccess: (state: DictationState) => queryClient.setQueryData(dictationKeys.state, state),
  });
}

/** Model actions; each refreshes the state afterwards. */
export function useModelActions() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: dictationKeys.state });
  const download = useMutation({
    mutationFn: (id: string) => bridge.dictation.downloadModel(id),
    onSettled: refresh,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => bridge.dictation.cancelDownload(id),
  });
  const remove = useMutation({
    mutationFn: (id: string) => bridge.dictation.deleteModel(id),
    onSettled: refresh,
  });
  return { download, cancel, remove };
}

/** The latest progress per model id, from the core's events. */
export function useModelProgress(): Record<string, DictationModelProgress> {
  const { bridge } = useServices();
  const [progress, setProgress] = useState<Record<string, DictationModelProgress>>({});
  useEffect(
    () =>
      bridge.dictation.onModelProgress((event) =>
        setProgress((current) => ({ ...current, [event.id]: event })),
      ),
    [bridge],
  );
  return progress;
}

/** The latest dictation status (phase and outcome). */
export function useDictationStatus(): DictationStatus | null {
  const { bridge } = useServices();
  const [status, setStatus] = useState<DictationStatus | null>(null);
  useEffect(() => bridge.dictation.onStatus(setStatus), [bridge]);
  return status;
}
