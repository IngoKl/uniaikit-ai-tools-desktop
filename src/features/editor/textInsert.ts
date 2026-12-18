/**
 * Puts text into the editor's `<textarea>` as one step the person can undo
 * with Ctrl+Z: `insertText` goes through the browser's own editing, which
 * keeps its undo history (WebView2). Where that is missing (tests), the
 * range is replaced directly and an `input` event tells React.
 */
export function insertText(
  element: HTMLTextAreaElement,
  from: number,
  to: number,
  text: string,
): void {
  element.focus();
  element.setSelectionRange(from, to);
  let done = false;
  try {
    done =
      typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
  } catch {
    done = false;
  }
  if (!done || element.value.slice(from, from + text.length) !== text) {
    element.setRangeText(text, from, to, "end");
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  // The new text stays selected, so the next task can work on it at once.
  element.setSelectionRange(from, from + text.length);
}
