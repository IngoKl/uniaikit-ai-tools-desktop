import type { TFunction } from "i18next";
import { isApiError } from "@/api/errors";
import { isBridgeError } from "@/platform/bridge";
import { formatBytes } from "./format";
import type { TotalTooLarge } from "./uploadLimits";

/**
 * The sentence to show for an error.
 *
 * The server's `detail` is already written for the person in their
 * language, so it wins. The client words only what it knows better: no
 * connection, an expired sign-in, rate limits, the native core's credential
 * store failing, and anything without detail.
 */
export function errorMessage(t: TFunction, error: unknown): string {
  // The native core could not keep or read the refresh token (Credential Manager).
  if (isBridgeError(error) && error.code === "credential_store_error") {
    return t("errors.credentialStore");
  }
  if (!isApiError(error)) return t("errors.generic");
  if (error.isNetwork) return t("errors.network");
  if (error.isUnauthorized) return t("errors.unauthorized");
  if (error.detail !== "") return error.detail;
  if (error.isRateLimited) {
    return error.retryAfterSeconds === undefined
      ? t("errors.rateLimitedShort")
      : t("errors.rateLimited", { count: error.retryAfterSeconds });
  }
  if (error.isClientOutdated) return t("errors.clientOutdated");
  if (error.code === "desktop_not_allowed") return t("errors.desktopNotAllowed");
  if (error.code === "account_deactivated") return t("errors.accountDeactivated");
  return t("errors.generic");
}

/** The sentence for files and text that are too large together. */
export function totalTooLargeText(t: TFunction, problem: TotalTooLarge, locale: string): string {
  return t(problem.withText ? "form.filesAndTextTooLarge" : "form.filesTooLarge", {
    size: formatBytes(problem.maxBytes, locale),
  });
}

/** The sentence for a sign-in that did not finish (native core codes). */
export function signInErrorMessage(t: TFunction, error: unknown): string {
  if (!isBridgeError(error)) return errorMessage(t, error);
  switch (error.code) {
    case "credential_store_error":
      return t("errors.credentialStore");
    case "network_error":
      return t("errors.network");
    case "sign_in_timed_out":
      return t("auth.errors.timedOut");
    case "sign_in_declined":
      return t("auth.errors.declined");
    case "browser_unavailable":
      return t("auth.errors.browser");
    default:
      return t("auth.errors.failed");
  }
}

/** The sentence for a run that failed, from the run's `{code, message}`. */
export function runErrorMessage(
  t: TFunction,
  error: { code: string; message: string } | null,
): string {
  if (error === null) return t("errors.generic");
  if (error.message !== "") return error.message;
  if (error.code === "network_error") return t("errors.network");
  if (error.code === "unauthorized") return t("errors.unauthorized");
  if (error.code === "rate_limited") return t("errors.rateLimitedShort");
  if (error.code === "client_outdated") return t("errors.clientOutdated");
  if (error.code === "tool_result_failed") return t("errors.toolResultFailed");
  return t("errors.generic");
}

/** The sentence for a link that would not open (the core refuses anything but http, https, mailto). */
export function openLinkErrorMessage(t: TFunction, error: unknown): string {
  if (isBridgeError(error) && error.code === "invalid_argument") return t("links.refused");
  return t("links.openFailed");
}

/** The sentence for a failed instance check or switch (native core codes). */
export function instanceErrorMessage(t: TFunction, error: unknown, platformName?: string): string {
  if (!isBridgeError(error)) return t("errors.generic");
  switch (error.code) {
    case "instance_invalid_url":
      return t("instance.errors.invalidUrl");
    case "instance_insecure_url":
      return t("instance.errors.insecureUrl");
    case "instance_unreachable":
      return t("instance.errors.unreachable");
    case "instance_not_uniaikit":
      return t("instance.errors.notUniaikit");
    case "instance_desktop_disabled":
      return platformName
        ? t("instance.errors.desktopDisabled", { name: platformName })
        : t("instance.errors.desktopDisabledGeneric");
    case "instance_locked":
      return t("instance.errors.locked");
    case "client_outdated":
      return error.message !== "" ? error.message : t("errors.clientOutdated");
    default:
      return t("errors.generic");
  }
}

/**
 * The sentence for a failed „Als Datei speichern“: the download from the
 * platform (an API error) or writing the file (native core codes).
 */
export function saveErrorMessage(t: TFunction, error: unknown): string {
  if (isApiError(error)) return errorMessage(t, error);
  if (isBridgeError(error) && error.code === "file_write_failed") return t("save.writeFailed");
  if (isBridgeError(error) && error.code === "file_type_refused") return t("save.typeRefused");
  return t("save.failed");
}

/** The sentence for a document that would not open or save (native core codes, or an API error). */
export function documentErrorMessage(t: TFunction, error: unknown): string {
  if (isBridgeError(error)) {
    switch (error.code) {
      case "not_text":
        return t("editor.errors.notText");
      case "document_too_large":
        return t("editor.errors.tooLarge");
      case "already_open":
        return t("editor.errors.alreadyOpen");
      case "file_changed":
        return t("editor.errors.changed");
      case "file_exists":
        return t("editor.errors.exists");
      case "file_read_failed":
        return t("editor.errors.readFailed");
      case "file_write_failed":
        return t("editor.errors.writeFailed");
      case "document_unknown":
        return t("editor.errors.unknown");
      default:
        return t("errors.generic");
    }
  }
  if (isApiError(error) && error.code === "file_changed") return t("editor.errors.changed");
  return errorMessage(t, error);
}

/** The sentence for a folder that could not be granted (native core codes). */
export function folderGrantErrorMessage(t: TFunction, error: unknown): string {
  if (isBridgeError(error) && error.code === "folder_not_allowed") {
    return t("chats.folders.notAllowed");
  }
  return t("chats.folders.addFailed");
}

/** The sentence for a setting the local store could not keep (native core codes). */
export function localStoreErrorMessage(t: TFunction, error: unknown): string {
  if (isBridgeError(error) && error.code === "store_full") return t("settings.storeFull");
  if (isBridgeError(error) && error.code === "network_error") return t("errors.network");
  return t("settings.notificationsFailed");
}

/** Dictation's codes from the native core (`DictationCode` in `src-tauri/src/dictation/mod.rs`). */
const DICTATION_CODES = [
  "binding_invalid",
  "shortcut_reserved",
  "shortcut_taken",
  "microphone_unavailable",
  "microphone_busy",
  "model_unknown",
  "model_not_installed",
  "model_busy",
  "model_download_failed",
  "model_download_canceled",
  "model_checksum_mismatch",
  "model_invalid_archive",
  "model_delete_failed",
  "not_enough_disk_space",
  "engine_failed",
  "paste_failed",
  "server_not_available",
  "server_failed",
  "insufficient_credits",
  "dictation_not_configured",
] as const;

/** The sentence for a dictation error (native core codes); unknown codes get the generic one. */
export function dictationErrorMessage(t: TFunction, error: unknown): string {
  if (!isBridgeError(error)) return t("errors.generic");
  const code = DICTATION_CODES.find((known) => known === error.code);
  return code === undefined ? t("errors.generic") : t(`dictation.errors.${code}`);
}

/** Native core codes of the meeting recorder that have their own sentence. */
const MEETING_CODES = [
  "meeting_busy",
  "meeting_unknown",
  "meeting_no_source",
  "microphone_unavailable",
  "system_audio_unavailable",
  "low_disk",
  "not_signed_in",
  "transcription_running",
  "no_audio",
  "file_read_failed",
  "file_write_failed",
] as const;

/** The sentence for a failed recorder command (native core codes). */
export function meetingErrorMessage(t: TFunction, error: unknown): string {
  const code = isBridgeError(error)
    ? MEETING_CODES.find((known) => known === error.code)
    : undefined;
  return code === undefined ? errorMessage(t, error) : t(`meetings.errors.${code}`);
}

/** Transcript error codes (open set) that have their own sentence. */
const TRANSCRIPT_CODES = [
  "insufficient_credits",
  "file_too_large",
  "forbidden",
  "rate_limited",
  "network_error",
  "not_signed_in",
  "canceled",
  "interrupted",
  "file_read_failed",
  "model_not_installed",
  "engine_failed",
] as const;

/** Codes whose sentence above speaks of parts to resume. */
const TRANSCRIPT_CAUSES = [
  "insufficient_credits",
  "rate_limited",
  "network_error",
  "not_signed_in",
  "canceled",
  "interrupted",
  "engine_failed",
] as const;

/**
 * Why a transcription stopped: the platform's own words when it sent any,
 * else a sentence for the code.
 */
export function transcriptErrorMessage(
  t: TFunction,
  transcript: { status?: string; errorCode?: string; errorDetail?: string },
): string | null {
  if (transcript.errorDetail !== undefined && transcript.errorDetail !== "") {
    return transcript.errorDetail;
  }
  if (transcript.errorCode === undefined || transcript.errorCode === "") return null;
  const code = TRANSCRIPT_CODES.find((known) => known === transcript.errorCode);
  // `done` with an error: a new run stopped before its first part, so there
  // is nothing to resume and no finished part to keep.
  if (transcript.status === "done") {
    if (code === undefined) return t("meetings.transcriptCauses.other");
    const cause = TRANSCRIPT_CAUSES.find((known) => known === code);
    if (cause !== undefined) return t(`meetings.transcriptCauses.${cause}`);
  }
  return code === undefined
    ? t("meetings.transcriptErrors.other")
    : t(`meetings.transcriptErrors.${code}`);
}

/** The sentence for a failed update check or install (native core codes). */
export function updateErrorMessage(t: TFunction, error: unknown): string {
  if (!isBridgeError(error)) return t("updates.failed");
  switch (error.code) {
    case "no_update":
      return t("updates.upToDate");
    case "update_in_progress":
      return t("updates.inProgress");
    case "updates_disabled":
      return t("updates.disabled");
    case "update_install_failed":
      return t("updates.installFailed");
    default:
      return t("updates.failed");
  }
}

/** Codes of a Nibdive turn (open set) that have their own sentence. */
const DESKTOP_AGENT_CODES = [
  "user_took_over",
  "sensitive_window",
  "capture_failed",
  "elevated_window",
  // A tool answer, not the turn's end; worded in case a turn error carries it.
  "app_changed",
  "device_unanswered",
  "device_error",
  "no_response",
  "no_progress",
  "step_limit",
  "time_limit",
  "mode_violation",
  "computer_use_disabled",
  "computer_use_unavailable",
  "turn_in_progress",
  "insufficient_credits",
] as const;

/**
 * Why a Nibdive turn ended without a result: the server's own
 * words when it sent any (they are already in the person's language), else
 * a sentence for the code.
 */
export function desktopAgentErrorMessage(
  t: TFunction,
  error: { code: string; message: string } | null,
): string {
  if (error === null) return t("errors.generic");
  if (error.message !== "") return error.message;
  // Stopp, Esc Esc and a canceled run read the same.
  if (error.code === "stopped" || error.code === "canceled") return t("desktopAgent.stopped");
  const code = DESKTOP_AGENT_CODES.find((known) => known === error.code);
  return code === undefined ? runErrorMessage(t, error) : t(`desktopAgent.errors.${code}`);
}
