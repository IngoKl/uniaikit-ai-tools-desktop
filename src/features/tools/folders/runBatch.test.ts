import { describe, expect, it, vi } from "vitest";
import { initialRunState, type RunState } from "@/runs/runState";
import { type BatchDeps, type BatchPart, runBatch } from "./runBatch";

const part = (...names: string[]): BatchPart => ({
  names,
  load: async () => ({ files: names.map((name) => new File(["x"], name)), problems: [] }),
});

const succeeded = (...filenames: string[]): RunState => ({
  ...initialRunState,
  phase: "succeeded",
  creditsCharged: "1.50",
  result: {
    markdown: "fertig",
    files: filenames.map((filename, index) => ({
      id: `f${index}`,
      filename,
      content_type: "application/pdf",
      size: null,
      url: `/f/${index}`,
    })),
  },
});

function deps(over: Partial<BatchDeps> = {}): BatchDeps {
  const written: string[] = [];
  return {
    files: {
      write: vi.fn(async (target) => {
        written.push(target.fileName);
        return { id: target.token, fileName: target.fileName };
      }),
    },
    folders: {
      target: vi.fn(async (_output, fileName) => ({
        token: fileName,
        fileName,
        extension: "pdf",
      })),
    },
    output: { token: "out", path: "C:\\out", name: "out" },
    runPart: vi.fn(async (files: File[]) => succeeded(...files.map((f) => `neu ${f.name}`))),
    resultBytes: vi.fn(async () => new Uint8Array([1])),
    describeError: () => "Fehler",
    describeRun: () => "Lauf fehlgeschlagen",
    onProgress: vi.fn(),
    isCanceled: () => false,
    ...over,
  };
}

describe("runBatch", () => {
  it("runs the parts in order, writes every result file and adds the credits", async () => {
    const outcome = await runBatch([part("a.pdf", "b.pdf"), part("c.pdf")], deps());
    expect(outcome.written.map((file) => file.fileName)).toEqual([
      "neu a.pdf",
      "neu b.pdf",
      "neu c.pdf",
    ]);
    expect(outcome.parts).toEqual({ total: 2, done: 2 });
    expect(outcome.credits).toBe(3);
    expect(outcome.texts).toEqual(["fertig", "fertig"]);
    expect(outcome.problems).toEqual([]);
  });

  it("stops after a part that fails and names the files it did not send", async () => {
    const runPart = vi
      .fn()
      .mockResolvedValueOnce(succeeded("neu a.pdf"))
      .mockResolvedValueOnce({ ...initialRunState, phase: "failed" })
      .mockResolvedValue(succeeded());
    const outcome = await runBatch(
      [part("a.pdf"), part("b.pdf"), part("c.pdf")],
      deps({ runPart }),
    );
    expect(runPart).toHaveBeenCalledTimes(2);
    expect(outcome.written).toHaveLength(1);
    expect(outcome.problems).toEqual([
      { name: "b.pdf", reason: { kind: "run_failed", message: "Lauf fehlgeschlagen" } },
      { name: "c.pdf", reason: { kind: "not_run", why: "failed" } },
    ]);
    expect(outcome.canceled).toBe(false);
  });

  it("stops when canceled and sends nothing more", async () => {
    let canceled = false;
    const runPart = vi.fn(async () => {
      canceled = true;
      return succeeded();
    });
    const outcome = await runBatch(
      [part("a.pdf"), part("b.pdf")],
      deps({ runPart, isCanceled: () => canceled }),
    );
    expect(runPart).toHaveBeenCalledTimes(1);
    expect(outcome.canceled).toBe(true);
    expect(outcome.problems).toEqual([
      { name: "b.pdf", reason: { kind: "not_run", why: "canceled" } },
    ]);
  });

  it("starts no run when canceled while the files are being read", async () => {
    let canceled = false;
    const slow: BatchPart = {
      names: ["a.pdf", "b.pdf", "c.pdf"],
      load: async () => {
        canceled = true;
        return {
          files: [new File(["x"], "a.pdf")],
          problems: [{ name: "b.pdf", reason: { kind: "read_failed" } }],
        };
      },
    };
    const runPart = vi.fn();
    const outcome = await runBatch(
      [slow, part("d.pdf")],
      deps({ runPart, isCanceled: () => canceled }),
    );
    expect(runPart).not.toHaveBeenCalled();
    expect(outcome.canceled).toBe(true);
    expect(outcome.problems).toEqual([
      { name: "b.pdf", reason: { kind: "read_failed" } },
      { name: "a.pdf", reason: { kind: "not_run", why: "canceled" } },
      { name: "c.pdf", reason: { kind: "not_run", why: "canceled" } },
      { name: "d.pdf", reason: { kind: "not_run", why: "canceled" } },
    ]);
  });

  it("writes nothing without an output folder", async () => {
    const outcome = await runBatch([part("a.pdf")], deps({ output: null }));
    expect(outcome.written).toEqual([]);
    expect(outcome.last?.phase).toBe("succeeded");
  });

  it("keeps the other results when one cannot be written", async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce({ code: "file_write_failed", message: "" })
      .mockImplementation(async (target) => ({ id: target.token, fileName: target.fileName }));
    const outcome = await runBatch([part("a.pdf", "b.pdf")], deps({ files: { write } }));
    expect(outcome.written.map((file) => file.fileName)).toEqual(["neu b.pdf"]);
    expect(outcome.problems).toEqual([
      { name: "neu a.pdf", reason: { kind: "write_failed", message: "Fehler" } },
    ]);
  });

  it("calls a file of a refused type not saved, not one that failed to load", async () => {
    const target = vi
      .fn()
      .mockRejectedValueOnce({ code: "file_type_refused", message: "" })
      .mockImplementation(async (_output, fileName) => ({ token: fileName, fileName }));
    const outcome = await runBatch([part("a.exe", "b.pdf")], deps({ folders: { target } }));
    expect(outcome.written.map((file) => file.fileName)).toEqual(["neu b.pdf"]);
    expect(outcome.problems).toEqual([
      { name: "neu a.exe", reason: { kind: "write_failed", message: "Fehler" } },
    ]);
  });

  it("ends a step that never settles with a problem instead of waiting for ever", async () => {
    const never = new Promise<Uint8Array>(() => {});
    const outcome = await runBatch(
      [part("a.pdf")],
      deps({ resultBytes: () => never, stepTimeoutMs: 20 }),
    );
    expect(outcome.written).toEqual([]);
    expect(outcome.problems).toEqual([
      { name: "neu a.pdf", reason: { kind: "download_failed", message: "Fehler" } },
    ]);
  });
});
