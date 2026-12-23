import { rmSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import pkg from "./package.json" with { type: "json" };

// Tauri loads the dev build from a fixed port (devUrl in src-tauri/tauri.conf.json).
// Mock mode runs in a browser on its own port, so both can run side by side.
const host = process.env.TAURI_DEV_HOST;
const TAURI_PORT = 1420;
const MOCK_PORT = 1430;

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // The mock platform's worker sits in public/ for `dev:mock`; the app never
    // loads it, so no build carries it into the installer.
    {
      name: "leave-out-mock-worker",
      apply: "build" as const,
      closeBundle: () =>
        rmSync(new URL("./dist/mockServiceWorker.js", import.meta.url), { force: true }),
    },
  ],
  define: {
    "import.meta.env.PACKAGE_VERSION": JSON.stringify(pkg.version),
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  clearScreen: false,
  // Tests keep their own cache, apart from a running (or killed) dev server's.
  cacheDir: mode === "test" ? "node_modules/.vite-test" : "node_modules/.vite",
  server: {
    port: mode === "mock" ? MOCK_PORT : TAURI_PORT,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    // WebView2 on Windows 10/11 is evergreen Chromium.
    target: "chrome120",
    // Source maps would ship inside the installer; keep them to dev builds.
    sourcemap: mode !== "production",
    // The bundle loads from disk, not the network; keep an eye on it anyway.
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        // The dictation overlay pill: its own small page and window.
        overlay: fileURLToPath(new URL("./overlay.html", import.meta.url)),
        // The Lernbegleitung's optional mini timer window.
        miniTimer: fileURLToPath(new URL("./mini-timer.html", import.meta.url)),
        // The quick bar: tools over any app, on a global shortcut.
        quickBar: fileURLToPath(new URL("./quick-bar.html", import.meta.url)),
        // Nib on the desktop: the optional pet window.
        nibPet: fileURLToPath(new URL("./nib-pet.html", import.meta.url)),
        // Nibdive: its pill and the full-monitor ink window.
        agentPill: fileURLToPath(new URL("./agent-pill.html", import.meta.url)),
        agentInk: fileURLToPath(new URL("./agent-ink.html", import.meta.url)),
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    // Stylesheets stay out of the tests, except the platform's tokens, which
    // src/app/tokens.test.ts reads as text.
    css: { include: [/contract[\\/]tokens\.css/] },
    restoreMocks: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/api/generated/**", "src/test/**", "src/**/*.test.{ts,tsx}"],
    },
  },
}));
