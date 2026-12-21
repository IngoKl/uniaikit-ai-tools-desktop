import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blockStrayDrops } from "./strayDrops";

/** A drag event as jsdom allows it: a plain cancelable event with a `dataTransfer`. */
function drag(type: "dragover" | "drop", types: string[], target: Element): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types, dropEffect: "copy" } });
  target.dispatchEvent(event);
  return event;
}

describe("blockStrayDrops", () => {
  let stop: () => void;

  beforeEach(() => {
    document.body.innerHTML = '<div id="page"><input id="field"><div id="zone"></div></div>';
    stop = blockStrayDrops();
  });
  afterEach(() => stop());

  const page = () => document.getElementById("page") as HTMLElement;

  it("refuses a file dropped where nothing takes it, so the view does not navigate", () => {
    expect(drag("drop", ["Files"], page()).defaultPrevented).toBe(true);
    expect(drag("drop", ["text/uri-list"], page()).defaultPrevented).toBe(true);
  });

  it("shows no drop cursor over such a place", () => {
    const event = drag("dragover", ["Files"], page());
    expect(event.defaultPrevented).toBe(true);
    expect((event as unknown as { dataTransfer: DataTransfer }).dataTransfer.dropEffect).toBe(
      "none",
    );
  });

  it("leaves a drop zone that handles the drop itself alone", () => {
    const zone = document.getElementById("zone") as HTMLElement;
    zone.addEventListener("dragover", (event) => event.preventDefault());
    const event = drag("dragover", ["Files"], zone);
    expect(event.defaultPrevented).toBe(true);
    expect((event as unknown as { dataTransfer: DataTransfer }).dataTransfer.dropEffect).toBe(
      "copy",
    );
  });

  it("leaves text fields and plain text drags alone", () => {
    expect(
      drag("drop", ["text/uri-list"], document.getElementById("field") as Element).defaultPrevented,
    ).toBe(false);
    expect(drag("drop", ["text/plain"], page()).defaultPrevented).toBe(false);
  });

  it("stops guarding when asked", () => {
    stop();
    expect(drag("drop", ["Files"], page()).defaultPrevented).toBe(false);
  });
});
