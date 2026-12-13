import type { TFunction } from "i18next";
import { isApiError } from "@/api/errors";
import { isBridgeError } from "@/platform/bridge";

/**
 * The sentence to show for an error.
 *
 * The server's `detail` is already written for the person in their
 * language, so it wins. The client words only what it knows better: no
 * connection, an expired sign-in, rate limits, and anything without detail.
 */
export function errorMessage(t: TFunction, error: unknown): string {
  if (!isApiError(error)) return t("errors.generic");
  if (error.isNetwork) return t("errors.network");
  if (error.isUnauthorized) return t("errors.unauthorized");
  if (error.detail !== "") return error.detail;
  if (error.isRateLimited) {
    return error.retryAfterSeconds === undefined
      ? t("errors.rateLimitedShort")
      : t("errors.rateLimited", { seconds: error.retryAfterSeconds });
  }
  if (error.isClientOutdated) return t("errors.clientOutdated");
  if (error.code === "desktop_not_allowed") return t("errors.desktopNotAllowed");
  if (error.code === "account_deactivated") return t("errors.accountDeactivated");
  return t("errors.generic");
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
  return t("errors.generic");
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
  return t("save.failed");
}

/** The sentence for a folder that could not be granted (native core codes). */
export function folderGrantErrorMessage(t: TFunction, error: unknown): string {
  if (isBridgeError(error) && error.code === "folder_not_allowed") {
    return t("chats.folders.notAllowed");
  }
  return t("chats.folders.addFailed");
}
