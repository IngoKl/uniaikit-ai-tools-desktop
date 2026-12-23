/**
 * The folders a person picked for one tool: the input folder with its
 * listing, the output folder, and how the two lie to each other.
 *
 * Folders are tokens the native core handed out; the UI never holds a path
 * it could send back (docs/architecture.md#tool-folders). The last pair per
 * tool is remembered by the core and offered again when the page opens. The
 * input folder is listed again on each `visit` of the page, which stays
 * mounted in between: its files may have changed.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useServices } from "@/app/services";
import type {
  ToolFolder,
  ToolFolderListing,
  ToolFolderRelation,
  ToolFolderRole,
} from "@/platform/bridge";

export interface FolderSelection {
  input: ToolFolder | null;
  output: ToolFolder | null;
  recursive: boolean;
  /** The input folder's files; `null` until listed or without an input folder. */
  listing: ToolFolderListing | null;
  listingError: unknown;
  loading: boolean;
  /** How the output folder lies to the input folder; `null` while one is missing. */
  relation: ToolFolderRelation | null;
  pick(role: ToolFolderRole, title: string): Promise<boolean>;
  clear(role: ToolFolderRole): void;
  setRecursive(recursive: boolean): void;
  /** Lists the input folder again (files may have changed). */
  refresh(): void;
}

export function useFolderSelection(
  toolId: string,
  extensions: readonly string[],
  enabled: boolean,
  visit: symbol,
): FolderSelection {
  const { bridge } = useServices();
  const [input, setInput] = useState<ToolFolder | null>(null);
  const [output, setOutput] = useState<ToolFolder | null>(null);
  const [recursive, setRecursive] = useState(false);
  const [listing, setListing] = useState<ToolFolderListing | null>(null);
  const [listingError, setListingError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [relation, setRelation] = useState<ToolFolderRelation | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const extensionKey = extensions.join("\n");

  // The last folders of this tool, once, when the page opens.
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    bridge.toolFolders.remembered(toolId).then(
      (last) => {
        if (!current) return;
        setInput((chosen) => chosen ?? last.input);
        setOutput((chosen) => chosen ?? last.output);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [bridge, toolId, enabled]);

  const listRun = useRef(0);
  useEffect(() => {
    // These only re-run the effect: a listing is read again on demand and on a visit.
    void refreshCount;
    void visit;
    if (input === null) {
      setListing(null);
      setListingError(null);
      setLoading(false);
      return;
    }
    const run = ++listRun.current;
    setLoading(true);
    bridge.toolFolders
      .list(input, { recursive, extensions: extensionKey === "" ? [] : extensionKey.split("\n") })
      .then(
        (found) => {
          if (run !== listRun.current) return;
          setListing(found);
          setListingError(null);
          setLoading(false);
        },
        (error: unknown) => {
          if (run !== listRun.current) return;
          setListing(null);
          setListingError(error);
          setLoading(false);
        },
      );
  }, [bridge, input, recursive, extensionKey, refreshCount, visit]);

  useEffect(() => {
    if (input === null || output === null) {
      setRelation(null);
      return;
    }
    let current = true;
    bridge.toolFolders.relation(input, output).then(
      (found) => {
        if (current) setRelation(found);
      },
      () => {
        if (current) setRelation(null);
      },
    );
    return () => {
      current = false;
    };
  }, [bridge, input, output]);

  const pick = useCallback(
    async (role: ToolFolderRole, title: string) => {
      const folder = await bridge.toolFolders.pick(toolId, role, title);
      if (folder === null) return false;
      if (role === "input") setInput(folder);
      else setOutput(folder);
      return true;
    },
    [bridge, toolId],
  );

  return {
    input,
    output,
    recursive,
    listing,
    listingError: listingError,
    loading,
    relation,
    pick,
    clear: (role) => (role === "input" ? setInput(null) : setOutput(null)),
    setRecursive,
    refresh: () => setRefreshCount((count) => count + 1),
  };
}
