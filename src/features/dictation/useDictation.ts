/**
 * Dictation's state in the UI: the core's settings and models (TanStack
 * Query over the bridge), its state, status and download events. The core
 * fetches the platform's dictation settings and model catalog itself; the
 * UI only reads the result and names models by id.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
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

/** How often the microphone list is read again while the settings are open. */
export const MICROPHONES_REFRESH_MS = 3000;

/**
 * The microphones, read again every few seconds and when the window gets
 * the focus, so a headset or audio interface plugged in (or pulled out)
 * shows up without reopening the settings. Windows sends the core no
 * notice it could pass on; reading the list is cheap.
 */
export function useMicrophones(enabled: boolean) {
  const { bridge } = useServices();
  return useQuery({
    queryKey: dictationKeys.microphones,
    queryFn: () => bridge.dictation.microphones(),
    enabled,
    refetchInterval: MICROPHONES_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });
}

export interface MicTest {
  active: boolean;
  /** 0..1 while active. */
  level: number;
  /** Why the test could not start, if it could not. */
  error: unknown;
  set(active: boolean): void;
}

/**
 * The microphone test: the core opens the chosen microphone and reports
 * only its level. It ends when asked, when the view closes or the window
 * is hidden, when a dictation starts and by itself after a minute.
 */
export function useMicTest(): MicTest {
  const { bridge } = useServices();
  const [active, setActive] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const running = useRef(false);

  useEffect(
    () =>
      bridge.dictation.onMicLevel((meter) => {
        if (!running.current) return;
        if (meter.active) {
          setLevel(meter.level);
        } else {
          running.current = false;
          setActive(false);
          setLevel(0);
        }
      }),
    [bridge],
  );

  const set = useCallback(
    (next: boolean) => {
      setError(null);
      running.current = next;
      setActive(next);
      setLevel(0);
      bridge.dictation.micTest(next).catch((reason: unknown) => {
        if (!next) return;
        running.current = false;
        setActive(false);
        setError(reason);
      });
    },
    [bridge],
  );

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && running.current) set(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (running.current) {
        running.current = false;
        void bridge.dictation.micTest(false).catch(() => {});
      }
    };
  }, [bridge, set]);

  return { active, level, error, set };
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
