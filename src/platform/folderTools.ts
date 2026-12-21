/**
 * Local folders in a plain browser (the mock dev build and tests): the folder
 * tools of a `tool_request` (`RunEventToolRequest`) on any
 * file tree, and the answer posted to `POST /api/v1/runs/{id}/tool-results/`
 * as the native core posts it. Two trees implement {@link FolderTree}: an
 * in-memory one (`fakeFolders.ts`) and a folder the person picked with the
 * browser's File System Access API (`browserFolders.ts`).
 */
import type { FoldersBridge, LocalFolderGrant, LocalToolOutcome, LocalToolRequest } from "./bridge";

/** One entry of a folder, by its name inside that folder. */
export interface TreeEntry {
  name: string;
  dir: boolean;
  size?: number;
  /** Milliseconds since the epoch. */
  modified?: number;
}

/**
 * A granted folder's files. Paths are relative and `/`-separated, already
 * checked by the caller; `""` is the folder itself.
 */
export interface FolderTree {
  /** The entry at `path`, or `null` when nothing is there. */
  stat(path: string): Promise<TreeEntry | null>;
  /** The entries directly inside the folder `path`. */
  children(path: string): Promise<TreeEntry[]>;
  readBytes(path: string): Promise<Uint8Array>;
  /** Writes a file, making missing parent folders. */
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  /** Makes a folder and its missing parents. */
  makeDir(path: string): Promise<void>;
  /** Removes a file or a folder with everything in it. */
  remove(path: string): Promise<void>;
  /**
   * Moves a file or folder to the Recycle Bin. Absent when the tree has none:
   * `delete_files` then fails each item with `trash_unavailable` and deletes
   * nothing.
   */
  trash?(path: string): Promise<void>;
}

/** The core's limit for a listing; past it the result says `truncated`. */
export const MAX_LIST_ENTRIES = 2000;
/** Text files read for a search or a diff; larger ones are skipped, like in the core. */
export const MAX_TEXT_BYTES = 256 * 1024;
const MAX_SEARCH_MATCHES = 50;
/** The most paths one `delete_files` call may name. */
export const MAX_DELETE_PATHS = 200;

export const SUPPORTED_TOOLS = new Set([
  "list_files",
  "read_file",
  "search_files",
  "write_file",
  "move_files",
  "copy_files",
  "make_folders",
  "delete_files",
]);

export class ToolRefusal extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function codeOf(error: unknown): string {
  if (error instanceof ToolRefusal) return error.code;
  if (error instanceof DOMException) {
    if (error.name === "NotFoundError") return "not_found";
    if (error.name === "NotAllowedError" || error.name === "SecurityError") return "grant_missing";
    if (error.name === "TypeMismatchError" || error.name === "InvalidModificationError") {
      return "file_exists";
    }
  }
  return "io_error";
}

/** A relative, `/`-separated path inside the folder; refuses anything that leaves it. */
export function cleanPath(raw: unknown, allowEmpty = false): string {
  if (typeof raw !== "string") throw new ToolRefusal("bad_arguments");
  const path = raw
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
  if (path === "") {
    if (allowEmpty) return "";
    throw new ToolRefusal("bad_arguments");
  }
  if (
    path.startsWith("/") ||
    path.includes(":") ||
    path.split("/").some((part) => part === ".." || part === "." || part === "")
  ) {
    throw new ToolRefusal("outside_grant");
  }
  return path;
}

export function versionOf(entry: TreeEntry): string {
  return `${entry.modified ?? 0}-${entry.size ?? 0}`;
}

function join(directory: string, name: string): string {
  return directory === "" ? name : `${directory}/${name}`;
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** UTF-8 text, or `null` for bytes that are not text. */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

interface Answer {
  result: Record<string, unknown>;
  file?: { name: string; bytes: Uint8Array };
  path?: string;
}

/** Fetches the bytes a `write_file` names by `content_url`. */
export type Download = (url: string) => Promise<Uint8Array>;

async function listFiles(tree: FolderTree, directory: string): Promise<Answer> {
  const root = await tree.stat(directory);
  if (root === null || !root.dir) throw new ToolRefusal("not_found");
  const entries: Record<string, unknown>[] = [];
  let truncated = false;
  const pending = [directory];
  while (pending.length > 0 && !truncated) {
    const current = pending.shift() ?? "";
    const children = await tree.children(current);
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (entries.length >= MAX_LIST_ENTRIES) {
        truncated = true;
        break;
      }
      const path = join(current, child.name);
      if (child.dir) {
        entries.push({ path, dir: true });
        pending.push(path);
      } else {
        entries.push({ path, dir: false, size: child.size ?? 0, version: versionOf(child) });
      }
    }
  }
  return { result: { entries, truncated }, path: directory };
}

async function searchFiles(tree: FolderTree, query: string): Promise<Answer> {
  const needle = query.toLowerCase();
  const matches: { path: string; excerpt?: string }[] = [];
  let truncated = false;
  let seen = 0;
  const pending = [""];
  while (pending.length > 0) {
    const current = pending.shift() ?? "";
    for (const child of await tree.children(current)) {
      const path = join(current, child.name);
      if (child.dir) {
        pending.push(path);
        continue;
      }
      seen += 1;
      if (matches.length >= MAX_SEARCH_MATCHES || seen > MAX_LIST_ENTRIES) {
        truncated = true;
        break;
      }
      let excerpt: string | undefined;
      if ((child.size ?? 0) <= MAX_TEXT_BYTES) {
        const text = decodeText(await tree.readBytes(path));
        excerpt = text
          ?.split("\n")
          .find((line) => line.toLowerCase().includes(needle))
          ?.trim();
      }
      if (excerpt !== undefined) matches.push({ path, excerpt });
      else if (path.toLowerCase().includes(needle)) matches.push({ path });
    }
    if (truncated) break;
  }
  return { result: { matches, truncated } };
}

async function copyEntry(tree: FolderTree, from: string, to: string): Promise<void> {
  const entry = await tree.stat(from);
  if (entry === null) throw new ToolRefusal("not_found");
  if (!entry.dir) {
    await tree.writeBytes(to, await tree.readBytes(from));
    return;
  }
  await tree.makeDir(to);
  for (const child of await tree.children(from)) {
    await copyEntry(tree, join(from, child.name), join(to, child.name));
  }
}

/** One move or copy of a file or folder; a taken `to` is never replaced. */
async function transfer(tree: FolderTree, rawFrom: unknown, rawTo: unknown, move: boolean) {
  const from = cleanPath(rawFrom);
  const to = cleanPath(rawTo);
  if ((await tree.stat(from)) === null) throw new ToolRefusal("not_found");
  if ((await tree.stat(to)) !== null) throw new ToolRefusal("file_exists");
  if (to.startsWith(`${from}/`)) throw new ToolRefusal("bad_arguments");
  const parent = parentOf(to);
  if (parent !== "") {
    const existing = await tree.stat(parent);
    if (existing !== null && !existing.dir) throw new ToolRefusal("file_exists");
    await tree.makeDir(parent);
  }
  await copyEntry(tree, from, to);
  if (move) await tree.remove(from);
}

async function batch(
  tree: FolderTree,
  tool: string,
  args: Record<string, unknown>,
): Promise<Answer> {
  if (tool === "delete_files") {
    if (!Array.isArray(args.paths) || args.paths.length > MAX_DELETE_PATHS) {
      throw new ToolRefusal("bad_arguments");
    }
    const done: string[] = [];
    const failed: { path: string; code: string }[] = [];
    for (const raw of args.paths) {
      try {
        // The grant's own folder is never deleted: an empty path is outside the call's reach.
        const path = cleanPath(raw, true);
        if (path === "") throw new ToolRefusal("outside_grant");
        if (tree.trash === undefined) throw new ToolRefusal("trash_unavailable");
        if ((await tree.stat(path)) === null) throw new ToolRefusal("not_found");
        await tree.trash(path);
        done.push(path);
      } catch (error) {
        failed.push({ path: String(raw), code: codeOf(error) });
      }
    }
    return { result: { done, failed } };
  }
  if (tool === "make_folders") {
    if (!Array.isArray(args.paths)) throw new ToolRefusal("bad_arguments");
    const done: string[] = [];
    const failed: { path: string; code: string }[] = [];
    for (const raw of args.paths) {
      try {
        const path = cleanPath(raw);
        const existing = await tree.stat(path);
        if (existing !== null && !existing.dir) throw new ToolRefusal("file_exists");
        await tree.makeDir(path);
        done.push(path);
      } catch (error) {
        failed.push({ path: String(raw), code: codeOf(error) });
      }
    }
    return { result: { done, failed } };
  }
  const move = tool === "move_files";
  const items = move ? args.moves : args.copies;
  if (!Array.isArray(items)) throw new ToolRefusal("bad_arguments");
  const done: { from: string; to: string }[] = [];
  const failed: { from: string; code: string }[] = [];
  for (const item of items) {
    const pair = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    try {
      await transfer(tree, pair.from, pair.to, move);
      done.push({ from: String(pair.from), to: String(pair.to) });
    } catch (error) {
      failed.push({ from: String(pair.from), code: codeOf(error) });
    }
  }
  return { result: { done, failed } };
}

async function writeFile(
  tree: FolderTree,
  args: Record<string, unknown>,
  download: Download,
): Promise<Answer> {
  const path = cleanPath(args.path);
  const hasText = typeof args.content === "string";
  const hasUrl = typeof args.content_url === "string";
  if (hasText === hasUrl) throw new ToolRefusal("bad_arguments");
  const existing = await tree.stat(path);
  if (existing?.dir) throw new ToolRefusal("file_exists");
  if ("expected_version" in args) {
    const expected = args.expected_version;
    if (expected === null && existing !== null) throw new ToolRefusal("file_exists");
    if (typeof expected === "string" && (existing === null || versionOf(existing) !== expected)) {
      throw new ToolRefusal("file_changed");
    }
  }
  const bytes = hasText
    ? new TextEncoder().encode(args.content as string)
    : await download(args.content_url as string);
  await tree.writeBytes(path, bytes);
  const written = await tree.stat(path);
  return {
    result: { path, version: written ? versionOf(written) : "", created: existing === null },
    path,
  };
}

/** Runs one folder tool on `tree`; a refused call throws {@link ToolRefusal}. */
export async function runTool(
  tree: FolderTree,
  writable: boolean,
  tool: string,
  args: Record<string, unknown>,
  download: Download,
): Promise<Answer> {
  if (!SUPPORTED_TOOLS.has(tool)) throw new ToolRefusal("unknown_tool");
  switch (tool) {
    case "list_files":
      return listFiles(tree, cleanPath(args.directory ?? "", true));
    case "read_file": {
      const path = cleanPath(args.path);
      const entry = await tree.stat(path);
      if (entry === null || entry.dir) throw new ToolRefusal("not_found");
      const bytes = await tree.readBytes(path);
      return {
        result: { path, size: bytes.length, version: versionOf(entry) },
        file: { name: path.split("/").pop() ?? path, bytes },
        path,
      };
    }
    case "search_files": {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (query === "") throw new ToolRefusal("bad_arguments");
      return searchFiles(tree, query);
    }
    default:
      if (!writable) throw new ToolRefusal("read_only");
      return tool === "write_file" ? writeFile(tree, args, download) : batch(tree, tool, args);
  }
}

/** A folder the person granted, with the tree behind it. */
export interface GrantedTree extends LocalFolderGrant {
  tree: FolderTree;
}

export interface FolderBridgeOptions {
  /** Lets the person pick a folder; `null` when canceled. */
  pick: (writable: boolean) => Promise<{ label: string; tree: FolderTree } | null>;
  /** The grants kept so far (e.g. restored after a reload). */
  restore?: () => Promise<GrantedTree[]>;
  /** Called after a grant was added or removed, to keep it (optional). */
  persist?: (grants: readonly GrantedTree[]) => Promise<void>;
  /** Called before a grant is used, e.g. to ask the browser for permission again. */
  prepare?: (grant: GrantedTree) => Promise<void>;
  /** Posts the answer to the platform: URL and multipart body. */
  post: (url: string, body: FormData) => Promise<void>;
  /** Downloads a `content_url` (absolute) with the bearer token. */
  download: Download;
  /** The chosen instance's address. */
  platformUrl: () => string | null;
  /** Whether {@link pick} opens a real folder dialog. */
  pickerAvailable: boolean;
}

/** The `FoldersBridge` over any tree: grants, tool dispatch and posting the answer. */
export function createFolderBridge(options: FolderBridgeOptions): FoldersBridge {
  const granted = new Map<string, GrantedTree>();
  let restored: Promise<void> | null = null;
  const ready = () => {
    restored ??= (async () => {
      for (const grant of (await options.restore?.().catch(() => [])) ?? []) {
        granted.set(grant.grant, grant);
      }
    })();
    return restored;
  };
  const keep = () => options.persist?.([...granted.values()]).catch(() => {});

  return {
    pickerAvailable: options.pickerAvailable,
    add: async (writable) => {
      await ready();
      const picked = await options.pick(writable);
      if (picked === null) return null;
      const grant = crypto.randomUUID().replaceAll("-", "");
      granted.set(grant, { grant, label: picked.label, writable, tree: picked.tree });
      await keep();
      return { grant, label: picked.label, writable };
    },
    list: async () => {
      await ready();
      return [...granted.values()].map(({ grant, label, writable }) => ({
        grant,
        label,
        writable,
      }));
    },
    // The browser stand-in keeps its grants in memory or in the browser: nothing to reset.
    grantsWereReset: async () => false,
    remove: async (grant) => {
      await ready();
      granted.delete(grant);
      await keep();
    },
    execute: async (request: LocalToolRequest): Promise<LocalToolOutcome> => {
      await ready();
      const form = new FormData();
      form.set("call_id", request.callId);
      const folder = granted.get(request.grant);
      let outcome: LocalToolOutcome;
      try {
        if (folder === undefined) throw new ToolRefusal("grant_missing");
        await options.prepare?.(folder);
        const download: Download = (url) => {
          const base = options.platformUrl();
          if (base === null) throw new ToolRefusal("io_error");
          return options.download(new URL(url, `${base}/`).toString());
        };
        const done = await runTool(
          folder.tree,
          folder.writable,
          request.tool,
          request.args,
          download,
        );
        form.set("outcome", "ok");
        form.set("result", JSON.stringify(done.result));
        if (done.file) form.set("file", new Blob([done.file.bytes as BlobPart]), done.file.name);
        const failedItems = done.result.failed;
        const doneItems = done.result.done;
        if (
          Array.isArray(failedItems) &&
          failedItems.length > 0 &&
          Array.isArray(doneItems) &&
          doneItems.length === 0
        ) {
          // Nothing of the batch happened: the activity line says why (the post stays `ok`).
          const first = failedItems[0] as { code?: unknown };
          outcome = { ok: false, code: typeof first.code === "string" ? first.code : "io_error" };
        } else {
          outcome = { ok: true, ...(done.path !== undefined && { path: done.path }) };
        }
      } catch (error) {
        const code = codeOf(error);
        form.set("outcome", "error");
        form.set("error_code", code);
        form.set("error_message", error instanceof Error ? error.message : code);
        const path = typeof request.args.path === "string" ? request.args.path : undefined;
        outcome = { ok: false, code, ...(path !== undefined && { path }) };
      }
      // The turn waits for this answer: when it did not arrive, say so (as the
      // native core does) instead of letting the turn stall unexplained.
      const base = options.platformUrl();
      if (base === null) return { ...outcome, ok: false, code: "upload_failed" };
      const url = `${base}/api/v1/runs/${encodeURIComponent(request.runId)}/tool-results/`;
      try {
        await options.post(url, form);
      } catch {
        return { ...outcome, ok: false, code: "upload_failed" };
      }
      return outcome;
    },
    readText: async (grant, path) => {
      await ready();
      const folder = granted.get(grant);
      if (folder === undefined) return null;
      try {
        const clean = cleanPath(path);
        const entry = await folder.tree.stat(clean);
        if (entry === null || entry.dir || (entry.size ?? 0) > MAX_TEXT_BYTES) return null;
        return decodeText(await folder.tree.readBytes(clean));
      } catch {
        return null;
      }
    },
  };
}
