import { describe, expect, it } from "vitest";
import { MemoryTree } from "./fakeFolders";
import { runTool, ToolRefusal } from "./folderTools";

const noDownload = async () => new Uint8Array([1, 2, 3]);

function tree() {
  return new MemoryTree({
    "a.txt": "Hallo Welt\n",
    "Scan.pdf": new Uint8Array([0x25, 0x50, 0x44, 0x46, 0]),
    "sub/b.txt": "zweite Datei",
  });
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ToolRefusal) return error.code;
    throw error;
  }
  return "no refusal";
}

describe("folder tools on a tree", () => {
  it("lists recursively, reads raw bytes and searches names and text", async () => {
    const files = tree();
    const listed = await runTool(files, false, "list_files", {}, noDownload);
    expect(
      (listed.result.entries as { path: string; dir: boolean }[]).map((entry) => entry.path),
    ).toEqual(["a.txt", "Scan.pdf", "sub", "sub/b.txt"]);

    const read = await runTool(files, false, "read_file", { path: "Scan.pdf" }, noDownload);
    expect(read.file?.bytes).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0]));

    const found = await runTool(files, false, "search_files", { query: "welt" }, noDownload);
    expect(found.result.matches).toEqual([{ path: "a.txt", excerpt: "Hallo Welt" }]);
  });

  it("refuses paths outside the folder and writes to a read-only one", async () => {
    const files = tree();
    expect(await refusal(runTool(files, true, "read_file", { path: "../x" }, noDownload))).toBe(
      "outside_grant",
    );
    expect(
      await refusal(
        runTool(files, false, "write_file", { path: "n.txt", content: "x" }, noDownload),
      ),
    ).toBe("read_only");
  });

  it("writes by version, downloads a document, and moves without replacing", async () => {
    const files = tree();
    expect(
      await refusal(
        runTool(
          files,
          true,
          "write_file",
          { path: "a.txt", content: "neu", expected_version: null },
          noDownload,
        ),
      ),
    ).toBe("file_exists");
    const doc = await runTool(
      files,
      true,
      "write_file",
      { path: "Berichte/Übersicht.docx", content_url: "/x", expected_version: null },
      noDownload,
    );
    expect(doc.result).toMatchObject({ path: "Berichte/Übersicht.docx", created: true });
    expect(await files.readBytes("Berichte/Übersicht.docx")).toEqual(new Uint8Array([1, 2, 3]));

    const moved = await runTool(
      files,
      true,
      "move_files",
      {
        moves: [
          { from: "sub", to: "Archiv/sub" },
          { from: "a.txt", to: "Scan.pdf" },
        ],
      },
      noDownload,
    );
    expect(moved.result).toEqual({
      done: [{ from: "sub", to: "Archiv/sub" }],
      failed: [{ from: "a.txt", code: "file_exists" }],
    });
    expect(await files.stat("sub")).toBeNull();
    expect(new TextDecoder().decode(await files.readBytes("Archiv/sub/b.txt"))).toBe(
      "zweite Datei",
    );
  });

  it("deletes into the tree's Recycle Bin, never the folder itself, and nothing without one", async () => {
    const files = tree();
    const deleted = await runTool(
      files,
      true,
      "delete_files",
      { paths: ["sub", "", "fehlt.txt"] },
      noDownload,
    );
    expect(deleted.result).toEqual({
      done: ["sub"],
      failed: [
        { path: "", code: "outside_grant" },
        { path: "fehlt.txt", code: "not_found" },
      ],
    });
    expect(await files.stat("sub/b.txt")).toBeNull();
    expect(
      await refusal(runTool(files, false, "delete_files", { paths: ["a.txt"] }, noDownload)),
    ).toBe("read_only");

    // A tree without `trash` (the browser's own folders) deletes nothing.
    const noTrash = tree();
    Object.defineProperty(noTrash, "trash", { value: undefined });
    const refused = await runTool(noTrash, true, "delete_files", { paths: ["a.txt"] }, noDownload);
    expect(refused.result).toEqual({
      done: [],
      failed: [{ path: "a.txt", code: "trash_unavailable" }],
    });
    expect(await noTrash.stat("a.txt")).not.toBeNull();
  });
});
