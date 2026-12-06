/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Platform for the browser dev build; unset in mock mode. */
  readonly VITE_PLATFORM_URL?: string;
  /** Injected by vite.config.ts from package.json. */
  readonly PACKAGE_VERSION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
