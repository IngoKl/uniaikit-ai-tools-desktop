/**
 * Local folders in the mock dev build, on real folders: the browser's File
 * System Access API (`showDirectoryPicker`, Chromium browsers). The person
 * picks a folder; its handle is kept in memory and in IndexedDB, so a
 * reload keeps the grant (the browser asks for permission again on first
 * use). The tools and the posted answers are the shared ones of
 * `folderTools.ts`. Not used in tests, nor in the app, where the native
 * core does this.
 */
import type { FoldersBridge } from "./bridge";
import {
  createFolderBridge,
  type FolderBridgeOptions,
  type FolderTree,
  type GrantedTree,
  ToolRefusal,
  type TreeEntry,
} from "./folderTools";

// The parts of the File System Access API this file uses; not all are in TypeScript's DOM types.
type Mode = "read" | "readwrite";
interface PermissionHandle {
  queryPermission?(options: { mode: Mode }): Promise<PermissionState>;
  requestPermission?(options: { mode: Mode }): Promise<PermissionState>;
}
type DirectoryHandle = FileSystemDirectoryHandle &
  PermissionHandle & {
    values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
  };
type PickerWindow = Window & {
  showDirectoryPicker?: (options: { mode: Mode; id: string }) => Promise<DirectoryHandle>;
};

/** Whether this browser can open real folders. */
export function canPickFolders(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as PickerWindow).showDirectoryPicker === "function"
  );
}

async function walk(root: DirectoryHandle, path: string): Promise<DirectoryHandle> {
  let current = root;
  for (const part of path === "" ? [] : path.split("/")) {
    current = (await current.getDirectoryHandle(part)) as DirectoryHandle;
  }
  return current;
}

function split(path: string): { parent: string; name: string } {
  const slash = path.lastIndexOf("/");
  return slash < 0
    ? { parent: "", name: path }
    : { parent: path.slice(0, slash), name: path.slice(slash + 1) };
}

/**
 * A picked folder as a {@link FolderTree}. It has no `trash`: the File System
 * Access API cannot reach the Recycle Bin and `removeEntry` deletes for good,
 * so `delete_files` answers `trash_unavailable` for each item and deletes
 * nothing. (The desktop app uses the Windows Recycle Bin.)
 */
class HandleTree implements FolderTree {
  constructor(private readonly root: DirectoryHandle) {}

  private async dirOf(path: string, create = false): Promise<DirectoryHandle> {
    let current = this.root;
    for (const part of path === "" ? [] : path.split("/")) {
      current = (await current.getDirectoryHandle(part, { create })) as DirectoryHandle;
    }
    return current;
  }

  async stat(path: string): Promise<TreeEntry | null> {
    if (path === "") return { name: this.root.name, dir: true };
    const { parent, name } = split(path);
    let folder: DirectoryHandle;
    try {
      folder = await walk(this.root, parent);
    } catch {
      return null;
    }
    try {
      const file = await (await folder.getFileHandle(name)).getFile();
      return { name, dir: false, size: file.size, modified: file.lastModified };
    } catch {
      // Not a file: a folder, or nothing.
    }
    try {
      await folder.getDirectoryHandle(name);
      return { name, dir: true };
    } catch {
      return null;
    }
  }

  async children(path: string): Promise<TreeEntry[]> {
    const folder = await this.dirOf(path);
    const entries: TreeEntry[] = [];
    for await (const handle of folder.values()) {
      if (handle.kind === "directory") {
        entries.push({ name: handle.name, dir: true });
      } else {
        const file = await (handle as FileSystemFileHandle).getFile();
        entries.push({
          name: handle.name,
          dir: false,
          size: file.size,
          modified: file.lastModified,
        });
      }
    }
    return entries;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const { parent, name } = split(path);
    const file = await (await (await this.dirOf(parent)).getFileHandle(name)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    const { parent, name } = split(path);
    const folder = await this.dirOf(parent, true);
    const handle = await folder.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes as BlobPart);
    await writable.close();
  }

  async makeDir(path: string): Promise<void> {
    await this.dirOf(path, true);
  }

  async remove(path: string): Promise<void> {
    const { parent, name } = split(path);
    await (await this.dirOf(parent)).removeEntry(name, { recursive: true });
  }
}

// --- Keeping the handles across a reload (IndexedDB stores them; session storage cannot).

const DB_NAME = "uniaikit-mock-folders";
const STORE = "grants";

interface StoredGrant {
  grant: string;
  label: string;
  writable: boolean;
  handle: DirectoryHandle;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "grant" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readStored(): Promise<StoredGrant[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as StoredGrant[]);
    request.onerror = () => reject(request.error);
  });
}

async function writeStored(grants: readonly StoredGrant[]): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    store.clear();
    for (const grant of grants) store.put(grant);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

export function createBrowserFolders(
  options: Pick<FolderBridgeOptions, "post" | "download" | "platformUrl">,
): FoldersBridge {
  // The handle behind each grant's tree, to keep it and to ask for permission again.
  const handles = new WeakMap<FolderTree, DirectoryHandle>();
  const asked = new Set<string>();

  const treeFor = (handle: DirectoryHandle) => {
    const tree = new HandleTree(handle);
    handles.set(tree, handle);
    return tree;
  };

  return createFolderBridge({
    ...options,
    pickerAvailable: true,
    pick: async (writable) => {
      const picker = (window as PickerWindow).showDirectoryPicker;
      if (picker === undefined) return null;
      try {
        const handle = await picker({
          mode: writable ? "readwrite" : "read",
          id: "uniaikit-folders",
        });
        return { label: handle.name, tree: treeFor(handle) };
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return null;
        throw error;
      }
    },
    restore: async () =>
      (await readStored()).map(
        (stored): GrantedTree => ({
          grant: stored.grant,
          label: stored.label,
          writable: stored.writable,
          tree: treeFor(stored.handle),
        }),
      ),
    persist: async (grants) => {
      const stored: StoredGrant[] = [];
      for (const grant of grants) {
        const handle = handles.get(grant.tree);
        if (handle)
          stored.push({ grant: grant.grant, label: grant.label, writable: grant.writable, handle });
      }
      await writeStored(stored);
    },
    // After a reload the browser forgets the permission; ask once per grant.
    prepare: async (grant) => {
      const handle = handles.get(grant.tree);
      if (handle === undefined || asked.has(grant.grant)) return;
      const mode: Mode = grant.writable ? "readwrite" : "read";
      let state = (await handle.queryPermission?.({ mode })) ?? "granted";
      if (state !== "granted") state = (await handle.requestPermission?.({ mode })) ?? "denied";
      if (state !== "granted") throw new ToolRefusal("grant_missing");
      asked.add(grant.grant);
    },
  });
}
