import { describe, expect, it } from "vitest";
import type { Tool } from "@/api/types";
import { writingTool } from "@/mocks/editor";
import {
  excerpt,
  fitSuggestion,
  insertion,
  prepareRequest,
  targetOf,
  wordDiff,
  writingTasks,
} from "./writingHelp";

const limits = { maxChars: 20, contextChars: 5 };

describe("writingTasks", () => {
  it("reads the tasks, tones and instruction from the tool's form", () => {
    const tasks = writingTasks(writingTool);
    expect(tasks.selection.map((task) => task.value)).toEqual([
      "umformulieren",
      "kuerzen",
      "ausfuehren",
      "korrigieren",
      "vereinfachen",
    ]);
    expect(tasks.continuation?.label).toBe("Weiterschreiben");
    expect(tasks.tone?.task.label).toBe("Tonfall ändern");
    expect(tasks.tone?.tones.map((tone) => tone.value)).toContain("locker");
    expect(tasks.tone?.defaultTone).toBe("sachlich");
    expect(tasks.own?.placeholder).toBe("z. B.: Mach daraus eine Aufzählung");
  });

  it("shows a task the server adds, and drops controls the server leaves out", () => {
    const tool: Tool = {
      ...writingTool,
      fields: [
        {
          name: "aktion",
          type: "select",
          label: "Aufgabe",
          required: false,
          options: [
            { value: "umformulieren", label: "Umformulieren" },
            { value: "einfache_sprache", label: "In Einfache Sprache" },
          ],
        },
      ],
    };
    const tasks = writingTasks(tool);
    expect(tasks.selection.map((task) => task.label)).toEqual([
      "Umformulieren",
      "In Einfache Sprache",
    ]);
    expect(tasks.continuation).toBeNull();
    expect(tasks.tone).toBeNull();
    expect(tasks.own).toBeNull();
  });
});

describe("prepareRequest", () => {
  const value = "0123456789ABCDEFGHIJ";

  it("sends the selection with a little text on each side", () => {
    const prepared = prepareRequest(value, { from: 10, to: 13 }, { task: "kuerzen" }, limits, 7);
    expect(prepared?.text).toBe("ABC");
    expect(prepared?.fields).toMatchObject({
      aktion: "kuerzen",
      text_davor: "56789",
      text_danach: "DEFGH",
      anweisung: "",
      bisheriger_vorschlag: "",
    });
    // No tone chosen: the tool's default applies.
    expect(prepared?.fields).not.toHaveProperty("tonfall");
    expect(prepared?.anchor).toMatchObject({ documentKey: 7, from: 10, to: 13, original: "ABC" });
  });

  it("continues from the text before the caret, up to the cap", () => {
    const long = `${"x".repeat(30)}Ende`;
    const caret = { from: long.length, to: long.length };
    const prepared = prepareRequest(long, caret, { task: "weiterschreiben" }, limits, 1);
    expect(prepared?.text).toBe(long.slice(-20));
    expect(prepared?.fields.text_davor).toBe("");
    expect(prepared?.anchor.before).toBe(long.slice(-20));
  });

  it("sends nothing for blank text", () => {
    expect(prepareRequest("   ", { from: 0, to: 3 }, { task: "kuerzen" }, limits, 1)).toBeNull();
  });

  it("passes the tone, the instruction and the previous suggestion", () => {
    const prepared = prepareRequest(
      value,
      { from: 0, to: 3 },
      { task: "eigene", instruction: "Als Liste", tone: "locker", previous: "alt" },
      limits,
      1,
    );
    expect(prepared?.fields).toMatchObject({
      aktion: "eigene",
      anweisung: "Als Liste",
      tonfall: "locker",
      bisheriger_vorschlag: "alt",
    });
  });
});

describe("targetOf", () => {
  it("tells the caret, a selection and one that is too long apart", () => {
    expect(targetOf("abc", { from: 1, to: 1 }, 10)).toBe("caret");
    expect(targetOf("a   b", { from: 1, to: 4 }, 10)).toBe("caret");
    expect(targetOf("abc", { from: 0, to: 2 }, 10)).toBe("selection");
    expect(targetOf("abcdef", { from: 0, to: 6 }, 5)).toBe("tooLong");
  });
});

describe("fitSuggestion", () => {
  it("unwraps a fence or quotes the model added, and keeps the selection's spacing", () => {
    const anchor = { task: "umformulieren", original: "\nalter Text " };
    expect(fitSuggestion("```markdown\nneuer Text\n```", anchor)).toBe("\nneuer Text ");
    expect(fitSuggestion("„neuer Text“", anchor)).toBe("\nneuer Text ");
  });

  it("keeps quotes the selection had", () => {
    expect(fitSuggestion('"Zitat"', { task: "korrigieren", original: '"Zitatt"' })).toBe('"Zitat"');
  });

  it("only trims a continuation", () => {
    expect(fitSuggestion("  weiter.  ", { task: "weiterschreiben", original: "" })).toBe("weiter.");
  });
});

describe("insertion", () => {
  const anchor = {
    documentKey: 1,
    task: "kuerzen",
    from: 4,
    to: 9,
    original: "lange",
    before: "",
  };

  it("replaces the passage, or puts the suggestion below it", () => {
    expect(insertion("Ein lange Satz", 1, anchor, "kurze", "replace")).toEqual({
      from: 4,
      to: 9,
      text: "kurze",
    });
    expect(insertion("Ein lange Satz", 1, anchor, " kurze ", "below")).toEqual({
      from: 9,
      to: 9,
      text: "\n\nkurze",
    });
  });

  it("refuses when the passage or the document changed", () => {
    expect(insertion("Ein Lange Satz", 1, anchor, "kurze", "replace")).toBeNull();
    expect(insertion("Ein lange Satz", 2, anchor, "kurze", "replace")).toBeNull();
  });

  it("continues with a space when the text ends in a word", () => {
    const continuation = {
      documentKey: 1,
      task: "weiterschreiben",
      from: 5,
      to: 5,
      original: "",
      before: "Hallo",
    };
    expect(insertion("Hallo", 1, continuation, "Welt.", "replace")?.text).toBe(" Welt.");
    expect(insertion("Hallx", 1, continuation, "Welt.", "replace")).toBeNull();
  });
});

describe("wordDiff", () => {
  it("marks the changed words", () => {
    expect(wordDiff("Teh meeting is on monday", "The meeting is on Monday")).toEqual([
      { op: "del", text: "Teh" },
      { op: "add", text: "The" },
      { op: "same", text: " meeting is on " },
      { op: "del", text: "monday" },
      { op: "add", text: "Monday" },
    ]);
  });
});

describe("excerpt", () => {
  it("keeps a short passage and shortens a long one in the middle", () => {
    expect(excerpt("Ein  kurzer\nSatz.")).toBe("Ein kurzer Satz.");
    const long = excerpt(`Anfang ${"x ".repeat(100)}Ende.`, 40);
    expect(long.startsWith("Anfang")).toBe(true);
    expect(long.endsWith("Ende.")).toBe(true);
    expect(long).toContain(" … ");
    expect(long.length).toBeLessThanOrEqual(42);
  });
});
