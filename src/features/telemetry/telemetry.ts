/**
 * Pseudonymous usage reports (docs/architecture.md#usage-reports): opt-in, asked
 * once after sign-in, changed under „Einstellungen“.
 *
 * Nothing is sent before the person agrees, and only while the platform
 * collects (`ClientConfig.features.telemetry`). Agreeing draws a random
 * installation id; while agreed, the app reports on start and then about
 * once a day (`reportTelemetry`). Withdrawing asks the platform to delete the
 * report (`deleteTelemetry`) and forgets the id. The local store is wiped on
 * sign-out, so the next sign-in asks again with a new id.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { unwrap } from "@/api/client";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { STORE_KEYS } from "@/platform/bridge";

/** How often a report is renewed while agreed. */
export const REPORT_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How often the app looks whether a report is due. */
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** `true` agreed, `false` declined, `null` not asked yet. */
export type TelemetryConsent = boolean | null;

export function parseConsent(raw: unknown): TelemetryConsent {
  return typeof raw === "boolean" ? raw : null;
}

/** Whether a report is due: never sent, or the last one is a day old. */
export function reportDue(lastSentMs: unknown, nowMs: number): boolean {
  return typeof lastSentMs !== "number" || nowMs - lastSentMs >= REPORT_INTERVAL_MS;
}

/** Whether this platform collects usage reports at all. */
export function useTelemetryOffered(): boolean {
  const config = useClientConfig();
  return config.data?.features.telemetry === true;
}

/** The person's answer and the way to change it. */
export function useTelemetryConsent() {
  const { bridge, api } = useServices();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.localStore(STORE_KEYS.telemetry);
  const query = useQuery({
    queryKey,
    queryFn: async () => parseConsent(await bridge.store.get(STORE_KEYS.telemetry)),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const mutation = useMutation({
    mutationFn: async (agree: boolean) => {
      if (agree) {
        const known = await bridge.store.get(STORE_KEYS.telemetryId);
        if (typeof known !== "string") {
          await bridge.store.set(STORE_KEYS.telemetryId, crypto.randomUUID());
        }
        await bridge.store.set(STORE_KEYS.telemetry, true);
        return;
      }
      const id = await bridge.store.get(STORE_KEYS.telemetryId);
      // Withdrawn first locally, so nothing more is sent even if the
      // platform cannot be reached; the deletion is then best effort.
      await bridge.store.set(STORE_KEYS.telemetry, false);
      await bridge.store.set(STORE_KEYS.telemetryId, null);
      await bridge.store.set(STORE_KEYS.telemetryLastSent, null);
      if (typeof id === "string") {
        await reportInFlight?.catch(() => {});
        await unwrap(
          api.DELETE("/api/v1/desktop/telemetry/{installation_id}/", {
            params: { path: { installation_id: id } },
          }),
        ).catch(() => {});
      }
    },
    onSuccess: (_, agree) => queryClient.setQueryData(queryKey, agree),
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  return { query, mutation };
}

/**
 * The report being sent, if any. A withdrawal waits for it before it asks
 * the platform to delete, or a late report would bring the record back.
 */
let reportInFlight: Promise<unknown> | null = null;

/**
 * Sends the report while the person agreed and the platform collects: on
 * start, then whenever a day has passed. A failed report is tried again at
 * the next check.
 */
export function useTelemetryReporter(): void {
  const { bridge, api, appInfo, i18n } = useServices();
  const offered = useTelemetryOffered();
  const { query } = useTelemetryConsent();
  const agreed = offered && query.data === true;

  useEffect(() => {
    if (!agreed) return;
    let live = true;
    let sending = false;
    const send = async () => {
      if (sending) return;
      sending = true;
      try {
        if (!reportDue(await bridge.store.get(STORE_KEYS.telemetryLastSent), Date.now())) return;
        const id = await bridge.store.get(STORE_KEYS.telemetryId);
        if (!live || typeof id !== "string") return;
        if ((await bridge.store.get(STORE_KEYS.telemetry)) !== true) return;
        const report = unwrap(
          api.POST("/api/v1/desktop/telemetry/", {
            body: {
              installation_id: id,
              language: i18n.language === "en" ? "en" : "de",
              locked_build: appInfo.instanceLocked,
            },
          }),
        );
        reportInFlight = report;
        try {
          await report;
        } finally {
          if (reportInFlight === report) reportInFlight = null;
        }
        if (live) await bridge.store.set(STORE_KEYS.telemetryLastSent, Date.now());
      } catch {
        // Tried again at the next check.
      } finally {
        sending = false;
      }
    };
    void send();
    const timer = window.setInterval(() => void send(), CHECK_INTERVAL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [agreed, api, appInfo.instanceLocked, bridge, i18n]);
}
