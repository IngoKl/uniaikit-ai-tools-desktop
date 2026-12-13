/**
 * Local folders as in-memory file trees: for tests, and for the mock dev
 * build in a browser that cannot open real folders. The tools and the
 * posted answers are the shared ones of `folderTools.ts`.
 */
import type { FoldersBridge } from "./bridge";
import {
  createFolderBridge,
  type FolderBridgeOptions,
  type FolderTree,
  type TreeEntry,
} from "./folderTools";

/** A folder the person "picks" in the browser: its name and files (path → content). */
export interface FakeFolder {
  label: string;
  files: Record<string, string | Uint8Array>;
}

/** What a granted folder holds in the mock: a few scans and notes. */
export function sampleFolder(): FakeFolder {
  return {
    label: "Scans",
    files: {
      "Rechnung_März.txt": "Rechnung Nr. 2026-031\nStadtwerke, März 2026\nBetrag: 84,20 €\n",
      "Scan_001.pdf": new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0xe2, 0xe3]),
      "Scan_001 (Kopie).pdf": new Uint8Array([
        0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0xe2, 0xe3,
      ]),
      "Scan_002.pdf": new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0xe2, 0xe4]),
      "Antrag.docx": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0xff, 0xfe]),
      "Notizen/Ideen.txt": "Ideen für das Seminar:\n- Think-Pair-Share\n- Kurzes Quiz\n",
    },
  };
}

interface MemoryFile {
  bytes: Uint8Array;
  modified: number;
}

/** A file tree in memory: files by path, and folders (also empty ones). */
export class MemoryTree implements FolderTree {
  private readonly files = new Map<string, MemoryFile>();
  private readonly dirs = new Set<string>([""]);
  private clock = 1;

  constructor(files: Record<string, string | Uint8Array> = {}) {
    for (const [path, content] of Object.entries(files)) {
      this.put(path, typeof content === "string" ? new TextEncoder().encode(content) : content);
    }
  }

  private put(path: string, bytes: Uint8Array) {
    this.addParents(path);
    this.files.set(path, { bytes, modified: this.clock++ });
  }

  private addParents(path: string) {
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      this.dirs.add(parts.slice(0, depth).join("/"));
    }
  }

  async stat(path: string): Promise<TreeEntry | null> {
    const name = path.split("/").pop() ?? path;
    if (this.dirs.has(path)) return { name, dir: true };
    const file = this.files.get(path);
    return file ? { name, dir: false, size: file.bytes.length, modified: file.modified } : null;
  }

  async children(path: string): Promise<TreeEntry[]> {
    const prefix = path === "" ? "" : `${path}/`;
    const direct = (candidate: string) =>
      candidate !== path &&
      candidate.startsWith(prefix) &&
      !candidate.slice(prefix.length).includes("/");
    const entries: TreeEntry[] = [];
    for (const dir of this.dirs) {
      if (direct(dir)) entries.push({ name: dir.slice(prefix.length), dir: true });
    }
    for (const [file, { bytes, modified }] of this.files) {
      if (direct(file)) {
        entries.push({ name: file.slice(prefix.length), dir: false, size: bytes.length, modified });
      }
    }
    return entries;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const file = this.files.get(path);
    if (file === undefined) throw new DOMException("missing", "NotFoundError");
    return file.bytes;
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    this.put(path, bytes);
  }

  async makeDir(path: string): Promise<void> {
    this.addParents(path);
    this.dirs.add(path);
  }

  async remove(path: string): Promise<void> {
    const prefix = `${path}/`;
    this.files.delete(path);
    this.dirs.delete(path);
    for (const file of [...this.files.keys()]) if (file.startsWith(prefix)) this.files.delete(file);
    for (const dir of [...this.dirs]) if (dir.startsWith(prefix)) this.dirs.delete(dir);
  }

  /** The stand-in has no Recycle Bin: "trashing" just removes the entries from memory. */
  async trash(path: string): Promise<void> {
    await this.remove(path);
  }
}

export interface FakeFoldersOptions
  extends Pick<FolderBridgeOptions, "post" | "download" | "platformUrl"> {
  /** Stands in for the folder dialog; `null` cancels. Defaults to {@link sampleFolder}. */
  chooseFolder?: (writable: boolean) => FakeFolder | null;
}

export function createFakeFolders(options: FakeFoldersOptions): FoldersBridge {
  const chooseFolder = options.chooseFolder ?? (() => sampleFolder());
  return createFolderBridge({
    post: options.post,
    download: options.download,
    platformUrl: options.platformUrl,
    pickerAvailable: false,
    pick: async (writable) => {
      const picked = chooseFolder(writable);
      return picked === null ? null : { label: picked.label, tree: new MemoryTree(picked.files) };
    },
  });
}
