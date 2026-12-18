import { isTauri } from "@tauri-apps/api/core";
import type { PlatformBridge } from "./bridge";
import { createBrowserBridge } from "./browser";
import { createTauriBridge } from "./tauri";

export type {
  AppInfo,
  AuthBridge,
  BridgeError,
  InstanceBridge,
  InstanceCandidate,
  PlatformBridge,
} from "./bridge";
export { isBridgeError } from "./bridge";

/** Picks the bridge for the current runtime. */
export function createPlatformBridge(): PlatformBridge {
  if (isTauri()) return createTauriBridge();
  // VITE_PLATFORM_URL locks the browser build to one instance, like
  // UNIAIKIT_PLATFORM_URL does for the app.
  return createBrowserBridge(
    import.meta.env.VITE_PLATFORM_URL ? { lockedUrl: import.meta.env.VITE_PLATFORM_URL } : {},
  );
}
