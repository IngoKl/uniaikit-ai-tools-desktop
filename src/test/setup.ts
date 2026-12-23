import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// A view test's first `findBy…`/`waitFor` waits for the whole start in jsdom:
// session, `/me`, the client config, Fluent's styles and often a stream. That
// is CPU work, so on a busy machine (all files run in parallel) the first test
// of a file can pass Testing Library's default of 1 s while Vitest's own
// 5 s per test (`testTimeout`) has time left. Give those waits most of the
// test's budget, staying below it so a miss fails with Testing Library's
// message and the DOM, not a bare test timeout.
configure({ asyncUtilTimeout: 4000 });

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
  Element.prototype.checkVisibility ??= () => true;

  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
