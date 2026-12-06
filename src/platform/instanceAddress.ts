/**
 * Address rules for the browser stand-in. In the app the native core decides
 * (`src-tauri/src/config.rs`, `parse_platform_url`); keep the two in step.
 */

export type AddressResult =
  | { ok: true; url: string }
  | { ok: false; code: "instance_invalid_url" | "instance_insecure_url" };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** `demo.uniaikit.de` → `https://demo.uniaikit.de`; https only, except this computer. */
export function parseInstanceAddress(raw: string): AddressResult {
  const trimmed = raw.trim();
  if (trimmed === "" || /\s/.test(trimmed)) return { ok: false, code: "instance_invalid_url" };
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, code: "instance_invalid_url" };
  }
  if (url.hostname === "" || url.username !== "" || url.password !== "") {
    return { ok: false, code: "instance_invalid_url" };
  }
  if (url.protocol === "http:" && !LOOPBACK.has(url.hostname)) {
    return { ok: false, code: "instance_insecure_url" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, code: "instance_invalid_url" };
  }
  const path = url.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${url.protocol}//${url.host}${path}` };
}

/** The host to show for an instance URL, e.g. `demo.uniaikit.de`. */
export function instanceHost(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url;
  }
}
