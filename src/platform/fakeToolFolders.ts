/**
 * Folders for tools that take files, in a plain browser (dev mock and
 * tests): in-memory folders that behave like the core's `tool_folders.rs`
 * where the UI can tell. Opaque tokens, the listing's rules (top level
 * unless asked, filtered by type, noise counted), the safe file name of a
 * result (`files::sanitize_file_name`), numbering instead of overwriting,
 * and the output folder's relation to the input folder. Writing goes
 * through `files.write`, which asks `claim` first.
 */
import type {
  BridgeError,
  SavedFile,
  SaveTarget,
  ToolFolder,
  ToolFolderFile,
  ToolFolderListing,
  ToolFolderRelation,
  ToolFolderRole,
  ToolFolderSkip,
  ToolFoldersBridge,
} from "./bridge";

export interface FakeFolderFile {
  /** Relative to the folder, with `/`. */
  path: string;
  /** The content; defaults to a few bytes. */
  bytes?: string | Uint8Array;
}

export interface FakeToolFolder {
  /** Like `C:\Beispiel\unsortiert`. */
  path: string;
  files?: FakeFolderFile[];
  /** Entries a listing reports as skipped. */
  skipped?: ToolFolderSkip[];
  /** Files `read` cannot read (a file that vanished or is locked). */
  unreadable?: string[];
}

export interface FakeToolFoldersOptions {
  /** Stands in for the folder dialog; `null` cancels. Defaults to the sample folders. */
  pick?: (toolId: string, role: ToolFolderRole) => FakeToolFolder | null;
  /** The last folders of a tool, as if remembered from an earlier session. */
  remembered?: Record<string, { input?: FakeToolFolder; output?: FakeToolFolder }>;
  /** Writes into this output folder fail (a full disk, a folder that vanished). */
  failWritesTo?: string[];
}

/** A file written into an output folder. */
export interface FakeWrittenFile {
  folder: string;
  fileName: string;
  bytes: Uint8Array;
}

export interface FakeToolFolders {
  bridge: ToolFoldersBridge;
  /** Everything written into output folders, in order. */
  written: FakeWrittenFile[];
  /** Used by the browser bridge's `files.write`: takes the write of a target this fake made. */
  claim(target: SaveTarget, bytes: Uint8Array): SavedFile | null;
}

const MOCK_PDF = "%PDF-1.4 mock";

/** What the dev mock offers when nobody scripts the dialog. */
export function sampleToolFolder(role: ToolFolderRole): FakeToolFolder {
  return role === "input"
    ? {
        path: String.raw`C:\Beispiel\unsortiert`,
        files: [
          { path: "Aufsatz 1.pdf", bytes: MOCK_PDF },
          { path: "Aufsatz 2.pdf", bytes: MOCK_PDF },
          { path: "Buch Kapitel 3.pdf", bytes: MOCK_PDF },
          { path: "Notizen.txt", bytes: "Notizen" },
        ],
      }
    : { path: String.raw`C:\Beispiel\sortiert`, files: [] };
}

function bridgeError(code: string): BridgeError {
  return { code, message: "" };
}

/** `C:\A\B\` → `c:/a/b`, to compare places the way Windows does. */
function normalized(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function folderName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? path
  );
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

function isNoise(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    name.startsWith(".") ||
    name.startsWith("~$") ||
    lower === "thumbs.db" ||
    lower === "desktop.ini"
  );
}

/** The core's `files::sanitize_file_name`, closely enough for the UI to behave the same. */
export function fakeSafeFileName(name: string, fallback = "Ergebnis"): string {
  const base = (name.split(/[\\/]/).pop() ?? "").trim();
  const dot = base.lastIndexOf(".");
  const stemRaw = dot > 0 ? base.slice(0, dot) : base;
  const extension = (dot > 0 ? base.slice(dot + 1) : "").replace(/[^A-Za-z0-9]/g, "").slice(0, 10);
  let stem = Array.from(stemRaw, (c) => (c < " " || '<>:"/\\|?*'.includes(c) ? " " : c))
    .join("")
    .split(/\s+/)
    .filter((part) => part !== "")
    .join(" ")
    .slice(0, 120)
    .replace(/[. ]+$/, "");
  if (stem === "") stem = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem.split(".")[0] ?? "")) stem += "_";
  return extension === "" ? stem : `${stem}.${extension}`;
}

/** The core's `files::RUNNABLE_TYPES`: what is never saved as a result. */
const RUNNABLE =
  /^(appx|bat|chm|cmd|com|cpl|dll|exe|hta|jar|jse?|lnk|ms[cip]|msix|pif|psm?1|reg|scf|scr|tvlink|url|vb[es]|website|ws[fh]|xll)$/i;

/** Refuses a result of such a type, as the core does. */
export function refuseRunnable(extension: string): void {
  if (RUNNABLE.test(extension)) throw bridgeError("file_type_refused");
}

/** `Bericht.pdf` → `Bericht (2).pdf`, the first name that is free. */
function numbered(name: string, taken: Set<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n += 1) {
    const candidate = `${stem} (${n})${extension}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function toBytes(content: string | Uint8Array | undefined): Uint8Array {
  if (content === undefined) return new TextEncoder().encode(MOCK_PDF);
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

export function createFakeToolFolders(options: FakeToolFoldersOptions = {}): FakeToolFolders {
  const pickFolder = options.pick ?? ((_toolId, role) => sampleToolFolder(role));
  /** Folders handed out, by token; the token follows the path. */
  const folders = new Map<string, FakeToolFolder>();
  const memory = new Map<string, { input?: FakeToolFolder; output?: FakeToolFolder }>(
    Object.entries(options.remembered ?? {}),
  );
  const written: FakeWrittenFile[] = [];
  /** Names taken in an output folder: what it held plus what was claimed. */
  const taken = new Map<string, Set<string>>();
  /** Targets made and not yet written. */
  const pending = new Map<string, { folder: FakeToolFolder; fileName: string }>();

  const register = (spec: FakeToolFolder): ToolFolder => {
    const token = `fake-folder:${normalized(spec.path)}`;
    folders.set(token, spec);
    return { token, path: spec.path, name: folderName(spec.path) };
  };
  const spec = (folder: ToolFolder): FakeToolFolder => {
    const found = folders.get(folder.token);
    if (found === undefined) throw bridgeError("tool_folder_unknown");
    return found;
  };
  const namesIn = (folder: FakeToolFolder): Set<string> => {
    const key = normalized(folder.path);
    let names = taken.get(key);
    if (names === undefined) {
      names = new Set((folder.files ?? []).map((file) => file.path.toLowerCase()));
      taken.set(key, names);
    }
    return names;
  };

  const bridge: ToolFoldersBridge = {
    pick: async (toolId, role) => {
      const chosen = pickFolder(toolId, role);
      if (chosen === null) return null;
      memory.set(toolId, { ...memory.get(toolId), [role]: chosen });
      return register(chosen);
    },
    remembered: async (toolId) => {
      const last = memory.get(toolId);
      return {
        input: last?.input ? register(last.input) : null,
        output: last?.output ? register(last.output) : null,
      };
    },
    list: async (folder, { recursive, extensions }) => {
      const wanted = extensions.map((extension) => extension.toLowerCase());
      const result: ToolFolderListing = {
        files: [],
        skipped: [...(spec(folder).skipped ?? [])],
        ignored: 0,
        truncated: false,
      };
      const sorted = [...(spec(folder).files ?? [])].sort((a, b) =>
        a.path.toLowerCase().localeCompare(b.path.toLowerCase()),
      );
      for (const file of sorted) {
        const name = file.path.split("/").pop() ?? file.path;
        if (file.path.includes("/") && !recursive) continue;
        if (isNoise(name) || (wanted.length > 0 && !wanted.includes(extensionOf(name)))) {
          result.ignored += 1;
          continue;
        }
        const listed: ToolFolderFile = { path: file.path, name, size: toBytes(file.bytes).length };
        result.files.push(listed);
      }
      return result;
    },
    read: async (folder, path) => {
      const current = spec(folder);
      const file = current.files?.find((candidate) => candidate.path === path);
      if (file === undefined || current.unreadable?.includes(path)) {
        throw bridgeError("file_read_failed");
      }
      return toBytes(file.bytes);
    },
    relation: async (input, output): Promise<ToolFolderRelation> => {
      const a = normalized(spec(input).path);
      const b = normalized(spec(output).path);
      if (a === b) return "same";
      if (b.startsWith(`${a}/`)) return "inside";
      if (a.startsWith(`${b}/`)) return "contains";
      return "apart";
    },
    target: async (output, fileName) => {
      const folder = spec(output);
      const safeName = fakeSafeFileName(fileName);
      refuseRunnable(extensionOf(safeName).slice(1));
      const name = numbered(safeName, namesIn(folder));
      // Claimed now, as the core's create-new write would at the write.
      namesIn(folder).add(name.toLowerCase());
      const token = crypto.randomUUID();
      pending.set(token, { folder, fileName: name });
      const dot = name.lastIndexOf(".");
      return { token, fileName: name, extension: dot > 0 ? name.slice(dot + 1) : "" };
    },
    open: async () => {},
  };

  return {
    bridge,
    written,
    claim: (target, bytes) => {
      const entry = pending.get(target.token);
      if (entry === undefined) return null;
      pending.delete(target.token);
      if (options.failWritesTo?.includes(entry.folder.path)) throw bridgeError("file_write_failed");
      written.push({ folder: entry.folder.path, fileName: entry.fileName, bytes });
      return { id: target.token, fileName: entry.fileName };
    },
  };
}
