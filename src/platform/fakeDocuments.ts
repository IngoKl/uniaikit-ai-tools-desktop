/**
 * Text files for the editor in a plain browser (dev mock and tests): an
 * in-memory disk that behaves like the core's `documents.rs` where the UI
 * can tell — one opaque handle per file, `stamp` checks (`file_changed`),
 * `not_text`, Save As asking for a place (here: `chooseSaveName`) and
 * refusing one that is open in another tab (`already_open`).
 */
import type {
  BridgeError,
  DocumentsBridge,
  OpenedDocument,
  SavedDocument,
  SaveFormat,
} from "./bridge";

export interface FakeDisk {
  /** File name → text. A `null` text stands for a file that is not text. */
  files: Map<string, string | null>;
  /** Bumped on every write; the stamp of a file is its version. */
  versions: Map<string, number>;
  /** Writes a file as another program would (a new stamp). */
  writeExternally(fileName: string, text: string | null): void;
}

export interface FakeDocumentsOptions {
  /** Stands in for the open dialog: the file name picked, `null` cancels. Defaults to the first file. */
  chooseFile?: (disk: FakeDisk) => string | null;
  /** Stands in for the save dialog: the name picked, `null` cancels. Defaults to the suggestion. */
  chooseSaveName?: (suggested: string) => string | null;
  /** The files on the fake disk at the start. */
  files?: Record<string, string | null>;
}

export const SAMPLE_DOCUMENTS: Record<string, string> = {
  "Projektskizze.md": `# Projektskizze: Lernvideos im Seminar

Im kommenden Semester wollen wir in dem Seminar kurze Lernvideos einsetzen, die von den Studierenden selbst erstellt werden. Die Studierenden sollen dabei lernen, fachliche Inhalte verständlich zu erklären und gleichzeitig ihre Medienkompetenz zu verbessern.

## Ziele

- Fachinhalte verständlich erklären
- Medienkompetenz stärken
- Feedback geben und annehmen

## Ablauf

In den ersten Wochen gibt es eine Einführung in Drehbuch und Schnitt. Danach arbeiten die Gruppen an ihren Videos, die am Ende im Plenum vorgestellt werden.
`,
  "Notizen.txt":
    "Teh meeting is on monday. We discused the budget and agreed to meet again next week.\n",
};

function bridgeError(code: string, message: string): BridgeError {
  return { code, message };
}

export function createFakeDisk(files: Record<string, string | null>): FakeDisk {
  const disk: FakeDisk = {
    files: new Map(Object.entries(files)),
    versions: new Map(Object.keys(files).map((name) => [name, 1])),
    writeExternally(fileName, text) {
      disk.files.set(fileName, text);
      disk.versions.set(fileName, (disk.versions.get(fileName) ?? 0) + 1);
    },
  };
  return disk;
}

export function createFakeDocuments(
  options: FakeDocumentsOptions = {},
): DocumentsBridge & { disk: FakeDisk } {
  const disk = createFakeDisk(options.files ?? SAMPLE_DOCUMENTS);
  const handles = new Map<string, string>();
  const chooseFile = options.chooseFile ?? ((d) => [...d.files.keys()][0] ?? null);
  const chooseSaveName = options.chooseSaveName ?? ((suggested) => suggested);
  const stampOf = (name: string) =>
    disk.files.has(name) ? `v${disk.versions.get(name) ?? 0}` : null;

  const write = (name: string, text: string): string => {
    disk.files.set(name, text);
    disk.versions.set(name, (disk.versions.get(name) ?? 0) + 1);
    return stampOf(name) ?? "";
  };
  const remember = (name: string) => {
    const known = [...handles].find(([, file]) => file === name)?.[0];
    const handle = known ?? crypto.randomUUID();
    handles.set(handle, name);
    return handle;
  };

  return {
    disk,
    async open() {
      const name = chooseFile(disk);
      if (name === null) return null;
      const text = disk.files.get(name);
      if (text === undefined) throw bridgeError("file_read_failed", "no such file");
      if (text === null) throw bridgeError("not_text", "not a text file");
      const opened: OpenedDocument = {
        handle: remember(name),
        fileName: name,
        text: text.replace(/\r\n/g, "\n"),
        stamp: stampOf(name) ?? "",
      };
      return opened;
    },
    async save(handle, text, expectedStamp) {
      const name = handles.get(handle);
      if (name === undefined) throw bridgeError("document_unknown", "unknown handle");
      if (expectedStamp !== null && stampOf(name) !== expectedStamp) {
        throw bridgeError("file_changed", "changed on disk");
      }
      const saved: SavedDocument = { handle, fileName: name, stamp: write(name, text) };
      return saved;
    },
    async saveAs(suggestedName, formats: readonly SaveFormat[], text, _like, others) {
      const extension = formats[0]?.extension;
      if (extension === undefined) throw bridgeError("invalid_argument", "no save format");
      const chosen = chooseSaveName(suggestedName);
      if (chosen === null) return null;
      const name = /\.[a-z0-9]+$/i.test(chosen) ? chosen : `${chosen}.${extension}`;
      if (others.some((handle) => handles.get(handle) === name)) {
        throw bridgeError("already_open", "open in another tab");
      }
      const stamp = write(name, text);
      return { handle: remember(name), fileName: name, stamp };
    },
    async close(handle) {
      handles.delete(handle);
    },
  };
}
