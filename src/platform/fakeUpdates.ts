/**
 * The updater in a plain browser (mock dev build, tests): no releases to
 * read, so it answers what it is told. It reports a short download, and
 * installing stands in for the installer's restart.
 */
import type { BridgeError, UpdateInfo, UpdateProgress, UpdatesBridge } from "./bridge";

export interface FakeUpdatesOptions {
  /** What a check finds; `null` (the default) means up to date. */
  available?: UpdateInfo | null;
  /** The code a check or download fails with, e.g. `update_failed`. */
  failWith?: string;
  /** Stands in for the installer restarting the app. */
  restart?: () => void;
}

/** The download the fake reports, in bytes. */
const FAKE_SIZE = 4_000_000;

export interface FakeUpdates extends UpdatesBridge {
  /** Lets a test announce a version, as a background check would. */
  emitAvailable(version: string): void;
}

export function createFakeUpdates(options: FakeUpdatesOptions = {}): FakeUpdates {
  const progress = new Set<(progress: UpdateProgress) => void>();
  const available = new Set<(version: string) => void>();
  let ready = false;
  const fail = (): BridgeError | null =>
    options.failWith === undefined ? null : { code: options.failWith, message: "fake" };

  return {
    check: async () => {
      const error = fail();
      if (error) throw error;
      return options.available ?? null;
    },
    download: async () => {
      const error = fail();
      if (error) throw error;
      if (!options.available) throw { code: "no_update", message: "fake" } satisfies BridgeError;
      for (const downloaded of [FAKE_SIZE / 2, FAKE_SIZE]) {
        for (const listener of progress) listener({ downloaded, total: FAKE_SIZE });
      }
      ready = true;
    },
    install: async () => {
      if (!ready) throw { code: "no_update", message: "fake" } satisfies BridgeError;
      ready = false;
      options.restart?.();
    },
    onProgress: (listener) => {
      progress.add(listener);
      return () => progress.delete(listener);
    },
    onAvailable: (listener) => {
      available.add(listener);
      return () => available.delete(listener);
    },
    emitAvailable: (version) => {
      for (const listener of available) listener(version);
    },
  };
}
