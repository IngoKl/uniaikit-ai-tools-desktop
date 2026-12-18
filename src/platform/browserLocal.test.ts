import { describe, expect, it } from "vitest";
import {
  createBrowserAppEvents,
  createBrowserStore,
  isAppRoute,
  isWebStoreKey,
  wipeBrowserStore,
} from "./browserLocal";

/** The same cases as `store.rs` and `notify.rs`. */
describe("the local store stand-in", () => {
  it("lets the web view reach only its namespaces", () => {
    expect(isWebStoreKey("settings.notifications")).toBe(true);
    expect(isWebStoreKey("nib.transcript")).toBe(true);
    expect(isWebStoreKey("inbox.last_seen")).toBe(false);
    expect(isWebStoreKey("timer.state")).toBe(false);
    for (const bad of ["", "settings", "settings.", "a..b", "Settings.x", "ui.a/b"]) {
      expect(isWebStoreKey(bad), bad).toBe(false);
    }
  });

  it("round-trips values, removes with null and refuses other keys", async () => {
    const storage = window.sessionStorage;
    storage.clear();
    const store = createBrowserStore(storage);

    expect(await store.get("settings.notifications")).toBeNull();
    await store.set("settings.notifications", false);
    expect(await store.get("settings.notifications")).toBe(false);
    await store.set("settings.notifications", null);
    expect(await store.get("settings.notifications")).toBeNull();
    await expect(store.get("inbox.last_seen")).rejects.toMatchObject({ code: "invalid_argument" });

    await store.set("ui.x", { a: 1 });
    wipeBrowserStore(storage);
    expect(await store.get("ui.x")).toBeNull();
  });
});

describe("toast routes and app events in the browser", () => {
  it("accepts only in-app routes as actions", () => {
    expect(isAppRoute("/inbox")).toBe(true);
    for (const bad of ["inbox", "//evil.example", "https://x", "/a\nb", "/a\\b"]) {
      expect(isAppRoute(bad), bad).toBe(false);
    }
  });

  it("hands app events to listeners until they unsubscribe", async () => {
    const events = createBrowserAppEvents();
    const counts: (number | null)[] = [];
    const stop = events.onUnreadCount((count) => counts.push(count));
    events.emitUnreadCount(2);
    stop();
    events.emitUnreadCount(5);
    expect(counts).toEqual([2]);
    expect(await events.unreadCount()).toBe(5);
  });
});
