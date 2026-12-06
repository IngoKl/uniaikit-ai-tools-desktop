import { setupWorker } from "msw/browser";
import { createHandlers } from "./handlers";

/**
 * Starts the mock platform in the browser dev build (`npm run dev:mock`).
 * It answers for any address, so every instance picked in the mock works.
 */
export async function startMockWorker(): Promise<void> {
  const worker = setupWorker(...createHandlers({ baseUrl: "*" }));
  await worker.start({ onUnhandledFrame: "bypass", quiet: true });
}
