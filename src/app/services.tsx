/**
 * The app's long-lived services, created once at startup and handed down
 * through React context. Components get them with {@link useServices};
 * tests build their own with {@link createServices} and a fake bridge.
 */
import type { i18n } from "i18next";
import { createContext, type ReactNode, useContext } from "react";
import { type ApiClient, createApiClient } from "@/api/client";
import { clientHeaderValue, createHttp, type FetchLike } from "@/api/http";
import type { AppInfo, PlatformBridge } from "@/platform";

/** App info once an instance is chosen; the app proper only runs then. */
export type ConnectedAppInfo = AppInfo & { platformUrl: string };

export function isConnected(appInfo: AppInfo): appInfo is ConnectedAppInfo {
  return appInfo.platformUrl !== null;
}

export interface Services {
  bridge: PlatformBridge;
  appInfo: ConnectedAppInfo;
  /** Authenticated fetch with the contract's headers; for streams and downloads. */
  http: FetchLike;
  /** Typed client for the JSON endpoints. */
  api: ApiClient;
  i18n: i18n;
}

/**
 * Capabilities this build announces in `X-UniAiKit-Client`. `local_folders`:
 * it runs the folder tools of a `tool_request`; `computer_use`: it runs the
 * `screen_act` calls of Nibdive (`CAPABILITIES` in `http.rs`).
 */
const CAPABILITIES: readonly string[] = ["local_folders", "computer_use"];

export async function createServices(
  bridge: PlatformBridge,
  i18nInstance: i18n,
): Promise<Services> {
  const appInfo = await bridge.appInfo();
  if (!isConnected(appInfo)) throw new Error("createServices needs a chosen instance");
  const http = createHttp({
    fetch: bridge.fetch,
    tokens: bridge.auth,
    clientHeader: clientHeaderValue(appInfo.version, appInfo.os, CAPABILITIES),
    getLocale: () => i18nInstance.language,
  });
  return {
    bridge,
    appInfo,
    http,
    api: createApiClient(appInfo.platformUrl, http),
    i18n: i18nInstance,
  };
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({
  services,
  children,
}: {
  services: Services;
  children: ReactNode;
}) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error("useServices must be used inside <ServicesProvider>");
  return services;
}
