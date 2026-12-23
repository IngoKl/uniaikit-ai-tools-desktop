/**
 * The editor's server state (tag `editor`): the tool behind
 * „KI-Hilfe“ and the person's folders on the platform, read and written as
 * the web's folder editor does (a save names the `updated_at` it read, so a
 * file changed in the meantime is refused with `file_changed`).
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@/api/client";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";

export const FOLDERS_PAGE_SIZE = 50;

/** The writing help, or `null` when the person may not use it. */
export function useWritingHelp(enabled: boolean) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.writingHelp,
    queryFn: async () => (await unwrap(api.GET("/api/v1/writing-help/"))).writing_help ?? null,
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useFolders(query: string, enabled = true) {
  const { api } = useServices();
  const q = query.trim().slice(0, 200);
  return useInfiniteQuery({
    queryKey: queryKeys.folderList(q),
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/v1/folders/", {
          params: {
            query: { limit: FOLDERS_PAGE_SIZE, offset: pageParam, ...(q !== "" && { q }) },
          },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => {
      const next = last.offset + last.count;
      return last.count > 0 && next < last.total ? next : undefined;
    },
    enabled,
  });
}

export function useFolderTree(folderId: string | null) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.folderTree(folderId ?? ""),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/folders/{folder_id}/", {
          params: { path: { folder_id: folderId ?? "" } },
        }),
      ),
    enabled: folderId !== null,
  });
}

export async function readFolderFile(
  api: ApiClient,
  folderId: string,
  path: string,
  signal?: AbortSignal,
) {
  const answer = await unwrap(
    api.GET("/api/v1/folders/{folder_id}/files/", {
      params: { path: { folder_id: folderId }, query: { path } },
      ...(signal && { signal }),
    }),
  );
  return answer.file;
}

export async function writeFolderFile(
  api: ApiClient,
  folderId: string,
  path: string,
  content: string,
  options: { expectedUpdatedAt: string | null; createOnly?: boolean },
) {
  const answer = await unwrap(
    api.PUT("/api/v1/folders/{folder_id}/files/", {
      params: { path: { folder_id: folderId }, query: { path } },
      body: {
        content,
        expected_updated_at: options.expectedUpdatedAt,
        create_only: options.createOnly === true,
      },
    }),
  );
  return answer.file;
}
