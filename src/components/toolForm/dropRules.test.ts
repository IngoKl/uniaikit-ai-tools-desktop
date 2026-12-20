import { describe, expect, it } from "vitest";
import { type DropRules, screenFiles } from "./dropRules";

const file = (name: string, size = 10, lastModified = 1): File => {
  const made = new File(["x"], name, { lastModified });
  Object.defineProperty(made, "size", { value: size });
  return made;
};

const rules: DropRules = { extensions: [".pdf", ".txt"], maxCount: 2, maxBytes: 100 };

describe("screenFiles", () => {
  it("takes files of an allowed type and size, keeping the ones already there", () => {
    const before = file("a.pdf");
    const result = screenFiles([before], [file("B.TXT")], rules);
    expect(result.files.map((f) => f.name)).toEqual(["a.pdf", "B.TXT"]);
    expect(result.refused).toEqual([]);
  });

  it("refuses a type the server does not list, by name", () => {
    const result = screenFiles([], [file("virus.exe"), file("ok.pdf")], rules);
    expect(result.files.map((f) => f.name)).toEqual(["ok.pdf"]);
    expect(result.refused).toEqual([{ kind: "file_type", file: "virus.exe" }]);
  });

  it("refuses a file above the size the platform takes", () => {
    const result = screenFiles([], [file("big.pdf", 101)], rules);
    expect(result.files).toEqual([]);
    expect(result.refused).toEqual([{ kind: "file_too_large", file: "big.pdf", maxBytes: 100 }]);
  });

  it("does not check the size when the platform names none", () => {
    const result = screenFiles([], [file("big.pdf", 10 ** 9)], { ...rules, maxBytes: undefined });
    expect(result.files).toHaveLength(1);
  });

  it("refuses the files that do not fit the count, naming each", () => {
    const result = screenFiles(
      [file("a.pdf")],
      [file("b.pdf"), file("c.pdf"), file("d.pdf")],
      rules,
    );
    expect(result.files.map((f) => f.name)).toEqual(["a.pdf", "b.pdf"]);
    expect(result.refused).toEqual([
      { kind: "too_many_files", file: "c.pdf", max: 2 },
      { kind: "too_many_files", file: "d.pdf", max: 2 },
    ]);
  });

  it("keeps a file picked twice once and does not refuse it", () => {
    const result = screenFiles([file("a.pdf")], [file("a.pdf")], rules);
    expect(result.files).toHaveLength(1);
    expect(result.refused).toEqual([]);
  });

  it("replaces the file when there is room for one, and refuses the extra ones", () => {
    const single = { ...rules, maxCount: 1 };
    const result = screenFiles([file("old.pdf")], [file("new.pdf"), file("more.pdf")], single);
    expect(result.files.map((f) => f.name)).toEqual(["new.pdf"]);
    expect(result.refused).toEqual([{ kind: "too_many_files", file: "more.pdf", max: 1 }]);
  });

  it("keeps the file when room for one and nothing usable arrives", () => {
    const single = { ...rules, maxCount: 1 };
    const result = screenFiles([file("old.pdf")], [file("virus.exe")], single);
    expect(result.files.map((f) => f.name)).toEqual(["old.pdf"]);
    expect(result.refused).toHaveLength(1);
  });
});
