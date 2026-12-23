/**
 * What the drafts promise beyond one view (the views' own tests show leaving
 * and coming back): they survive a restart, and a store that is slow or fails
 * neither loses what was typed nor what it already keeps.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LocalStoreBridge, STORE_KEYS } from "@/platform/bridge";
import { DraftsProvider, useDraft } from "./drafts";

function Field({ id }: { id: string }) {
  const [draft, setDraft] = useDraft(id);
  return (
    <>
      <input
        aria-label={id}
        value={typeof draft === "string" ? draft : ""}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="button" onClick={() => setDraft(undefined)}>
        {`${id} abgeben`}
      </button>
    </>
  );
}

function show(store: LocalStoreBridge) {
  return render(
    <DraftsProvider store={store}>
      <Field id="a" />
      <Field id="b" />
    </DraftsProvider>,
  );
}

/** A store in memory that answers at once; `kept` is what it holds. */
function memoryStore(kept: unknown = null) {
  const state = { kept };
  const store = {
    get: vi.fn<LocalStoreBridge["get"]>(async () => state.kept),
    set: vi.fn<LocalStoreBridge["set"]>(async (_key, value) => {
      state.kept = value;
    }),
  };
  return { store, state };
}

const field = (id: string) => screen.getByRole("textbox", { name: id });
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });
/** Past the pause before a write; what the store answers at once is done, too. */
const wait = () => act(() => vi.advanceTimersByTimeAsync(1000));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("drafts", () => {
  it("come back after a restart until they are handed in", async () => {
    const { store, state } = memoryStore();
    const first = show(store);
    type("a", "Halb fertig");
    await wait();
    expect(store.set).toHaveBeenLastCalledWith(STORE_KEYS.drafts, { a: "Halb fertig" });
    first.unmount();

    show(store);
    await wait();
    expect(field("a")).toHaveValue("Halb fertig");
    fireEvent.click(screen.getByRole("button", { name: "a abgeben" }));
    await wait();
    expect(state.kept).toBeNull();
  });

  it("write a text while it is typed, not only after a pause", async () => {
    const { store, state } = memoryStore();
    show(store);
    await wait();
    for (const text of ["E", "Ei", "Ein", "Eine"]) {
      type("a", text);
      await act(() => vi.advanceTimersByTimeAsync(200));
    }
    expect(state.kept).toEqual({ a: "Ein" });
  });

  it("keep what was changed before the store answered", async () => {
    let answer = (_kept: unknown) => {};
    const { store, state } = memoryStore();
    store.get.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    show(store);
    type("a", "Neu");
    fireEvent.click(screen.getByRole("button", { name: "b abgeben" }));
    answer({ a: "Alt", b: "Schon abgegeben", c: "Woanders" });
    await wait();
    expect(field("a")).toHaveValue("Neu");
    expect(field("b")).toHaveValue("");
    expect(state.kept).toEqual({ a: "Neu", c: "Woanders" });
  });

  it("never write over drafts that could not be read", async () => {
    const { store, state } = memoryStore({ b: "Von gestern" });
    store.get.mockRejectedValueOnce({ code: "network", message: "" });
    store.get.mockRejectedValueOnce({ code: "network", message: "" });
    show(store);
    type("a", "Heute");
    await wait();
    expect(store.set).not.toHaveBeenCalled();
    expect(field("a")).toHaveValue("Heute");

    // The next change tries again and finds what was kept.
    type("a", "Heute mehr");
    await wait();
    expect(field("b")).toHaveValue("Von gestern");
    expect(state.kept).toEqual({ a: "Heute mehr", b: "Von gestern" });
  });

  it("write one after the other, so the newest text lands last", async () => {
    const { store } = memoryStore();
    let done = () => {};
    store.set.mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    show(store);
    type("a", "Eins");
    await wait();
    type("a", "Eins zwei");
    await wait();
    expect(store.set).toHaveBeenCalledTimes(1);
    done();
    await wait();
    expect(store.set).toHaveBeenCalledTimes(2);
    expect(store.set).toHaveBeenLastCalledWith(STORE_KEYS.drafts, { a: "Eins zwei" });
  });

  it("write nothing after the person signed out", async () => {
    const { store } = memoryStore();
    const view = show(store);
    await wait();
    type("a", "Gerade noch");
    view.unmount();
    await wait();
    expect(store.set).not.toHaveBeenCalled();
  });
});
