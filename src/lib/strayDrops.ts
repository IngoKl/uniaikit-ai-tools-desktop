/**
 * Keeps a stray drop from replacing the app.
 *
 * The main window runs with Tauri's own drag-and-drop off
 * (`dragDropEnabled: false` in `tauri.conf.json`), so the drop zones get the
 * browser's drag events. Everywhere else a dropped file or link would make
 * the web view navigate to it (`file:///…` or a web page), and the app would
 * be gone until the next start. A drop that nothing handled is refused
 * instead; zones that call `preventDefault` themselves keep working, and so
 * do text fields (a dropped link in one is text, not navigation).
 */

const NAVIGATING_TYPES = ["Files", "text/uri-list"];

function navigates(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer?.types ?? []);
  return NAVIGATING_TYPES.some((type) => types.includes(type));
}

function inTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target.isContentEditable)
  );
}

/** Refuses drops no one handled; returns a function that removes the guard. */
export function blockStrayDrops(target: EventTarget = window): () => void {
  const refuse = (event: Event) => {
    const drag = event as DragEvent;
    if (drag.defaultPrevented || !navigates(drag) || inTextField(drag.target)) return;
    drag.preventDefault();
    // No „drop here“ cursor over a place that takes nothing.
    if (drag.type === "dragover" && drag.dataTransfer) drag.dataTransfer.dropEffect = "none";
  };
  target.addEventListener("dragover", refuse);
  target.addEventListener("drop", refuse);
  return () => {
    target.removeEventListener("dragover", refuse);
    target.removeEventListener("drop", refuse);
  };
}
