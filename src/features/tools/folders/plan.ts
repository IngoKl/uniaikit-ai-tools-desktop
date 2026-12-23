/**
 * What a folder's files become as runs, free of React.
 *
 * The limits come from the server: `Tool.accepts.files.max_count` and
 * `upload.max_files_per_run` bound the files of one run, `upload.max_file_bytes`
 * one file. A file over the size limit cannot be sent at all and is left out
 * by name. The rest goes in parts of at most the per-run count, one run
 * each, in order.
 */
import type { Tool } from "@/api/types";
import { type FileZone, fileZones } from "@/components/toolForm/model";
import type { ToolFolderFile } from "@/platform/bridge";

export interface BatchLimits {
  /** Files of one run. */
  maxFilesPerRun: number;
  /** The largest single file the platform takes, when it says. */
  maxFileBytes?: number | undefined;
}

export interface BatchPlan {
  /** What will be sent, in runs of at most `maxFilesPerRun` files. */
  parts: ToolFolderFile[][];
  /** Files over the size limit: never sent. */
  tooLarge: ToolFolderFile[];
  /** Files that will be sent. */
  count: number;
  /** Their total size. */
  bytes: number;
}

/**
 * The place a folder's files go to: the tool's only upload. `null` for a tool
 * that takes no files and for one that asks for several different documents:
 * a folder does not say which file is which.
 */
export function folderZone(tool: Tool): FileZone | null {
  const zones = fileZones(tool);
  return zones.length === 1 ? (zones[0] ?? null) : null;
}

/** The files one run of the tool takes: its own limit and the platform's, whichever is lower. */
export function filesPerRun(tool: Tool, platformMax: number | undefined): number {
  const own = tool.accepts.files.max_count;
  return platformMax !== undefined && platformMax > 0 ? Math.min(own, platformMax) : own;
}

export function planBatch(files: readonly ToolFolderFile[], limits: BatchLimits): BatchPlan {
  const perRun = Math.max(1, limits.maxFilesPerRun);
  const sendable: ToolFolderFile[] = [];
  const tooLarge: ToolFolderFile[] = [];
  for (const file of files) {
    if (limits.maxFileBytes !== undefined && file.size > limits.maxFileBytes) tooLarge.push(file);
    else sendable.push(file);
  }
  const parts: ToolFolderFile[][] = [];
  for (let index = 0; index < sendable.length; index += perRun) {
    parts.push(sendable.slice(index, index + perRun));
  }
  return {
    parts,
    tooLarge,
    count: sendable.length,
    bytes: sendable.reduce((sum, file) => sum + file.size, 0),
  };
}

/** `1.5 MB`, `300 KB`, `12 B`: sizes of a folder's files, finer than `formatBytes` (whole megabytes). */
export function formatSize(bytes: number, locale: string): string {
  const [value, unit] =
    bytes >= 1024 * 1024
      ? [bytes / (1024 * 1024), "megabyte"]
      : bytes >= 1024
        ? [bytes / 1024, "kilobyte"]
        : [bytes, "byte"];
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    maximumFractionDigits: unit === "megabyte" ? 1 : 0,
  }).format(value);
}
