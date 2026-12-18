import "@testing-library/jest-dom/vitest";

// When a mock reads a multipart body, Node's parser makes Node files and
// checks them against the global File, which jsdom replaces; the global is
// Node's so that check holds. A Node File a test or the app appends to a
// FormData still turns into text there (jsdom's FormData takes only its own).
const { process } = globalThis as unknown as {
  process: { getBuiltinModule(id: "node:buffer"): { File: typeof File } };
};
globalThis.File = process.getBuiltinModule("node:buffer").File;

// jsdom lacks a few browser APIs that Fluent UI and the theme hook use.
if (typeof window !== "undefined") {
  window.matchMedia ??= (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;

  window.scrollTo = () => {};
  Element.prototype.scrollIntoView ??= () => {};

  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
