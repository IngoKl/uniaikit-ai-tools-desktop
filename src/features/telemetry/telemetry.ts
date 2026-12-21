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
 *
 * Every answer is also recorded with its time and the version of the consent
 * text the person saw (`ConsentRecord`, shown under „Einstellungen“); it
 * lives in the same store and goes with it.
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

/**
 * The version of the consent text (`telemetry.askTitle`, `askText`,
 * `askChange`, `agree` and `decline` in both languages). Change it whenever
 * one of them changes; `telemetry.test.tsx` fails until it does.
 */
export const CONSENT_TEXT_VERSION = "2026-12-21";

/** `true` agreed, `false` declined, `null` not asked yet. */
export type TelemetryConsent = boolean | null;

/** What the person did: `withdrawn` is a decline after an agreement. */
export type ConsentAnswer = "agreed" | "declined" | "withdrawn";

/** When and how the person answered, and which text they saw. */
export interface ConsentRecord {
  answer: ConsentAnswer;
  /** ISO 8601 time of the answer. */
  at: string;
  /** `CONSENT_TEXT_VERSION` at the answer; `null` for a withdrawal of an agreement that has none. */
  text_version: string | null;
}

/** The stored record; anything that is not one reads as none. */
export function parseConsentRecord(raw: unknown): ConsentRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { answer, at, text_version: version } = raw as Record<string, unknown>;
  if (answer !== "agreed" && answer !== "declined" && answer !== "withdrawn") return null;
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return null;
  return { answer, at, text_version: typeof version === "string" ? version : null };
}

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
  const recordKey = queryKeys.localStore(STORE_KEYS.telemetryConsent);
  const query = useQuery({
    queryKey,
    queryFn: async () => parseConsent(await bridge.store.get(STORE_KEYS.telemetry)),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const mutation = useMutation({
    mutationFn: async (agree: boolean): Promise<ConsentRecord> => {
      const at = new Date().toISOString();
      if (agree) {
        const known = await bridge.store.get(STORE_KEYS.telemetryId);
        if (typeof known !== "string") {
          await bridge.store.set(STORE_KEYS.telemetryId, crypto.randomUUID());
        }
        // The record first: a report is never sent without one.
        const record: ConsentRecord = {
          answer: "agreed",
          at,
          text_version: CONSENT_TEXT_VERSION,
        };
        await bridge.store.set(STORE_KEYS.telemetryConsent, record);
        await bridge.store.set(STORE_KEYS.telemetry, true);
        return record;
      }
      const id = await bridge.store.get(STORE_KEYS.telemetryId);
      const withdrawn = (await bridge.store.get(STORE_KEYS.telemetry)) === true;
      const before = parseConsentRecord(await bridge.store.get(STORE_KEYS.telemetryConsent));
      const record: ConsentRecord = withdrawn
        ? { answer: "withdrawn", at, text_version: before?.text_version ?? null }
        : { answer: "declined", at, text_version: CONSENT_TEXT_VERSION };
      // Withdrawn first locally, so nothing more is sent even if the
      // platform cannot be reached; the deletion is then best effort.
      await bridge.store.set(STORE_KEYS.telemetry, false);
      // A record that cannot be kept is reported after the withdrawal is through.
      const recorded = bridge.store.set(STORE_KEYS.telemetryConsent, record).then(
        () => null,
        (error: unknown) => ({ error }),
      );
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
      const failure = await recorded;
      if (failure !== null) throw failure.error;
      return record;
    },
    onSuccess: (record, agree) => {
      queryClient.setQueryData(queryKey, agree);
      queryClient.setQueryData(recordKey, record);
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: recordKey });
    },
  });
  return { query, mutation };
}

/** When and how the person answered; `null` before an answer (or for one given without a record). */
export function useConsentRecord() {
  const { bridge } = useServices();
  return useQuery({
    queryKey: queryKeys.localStore(STORE_KEYS.telemetryConsent),
    queryFn: async () => parseConsentRecord(await bridge.store.get(STORE_KEYS.telemetryConsent)),
    staleTime: Number.POSITIVE_INFINITY,
  });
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
