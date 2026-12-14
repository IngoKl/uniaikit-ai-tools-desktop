/**
 * Data for Nachrichten (contract 1.2.0, tag `inbox`): the list, one
 * message, and the writes (read/unread, delete, „Alle gelesen“). Every
 * write answers the unread count; it goes to the native core at once, so
 * tray and badge do not wait for the next poll. A list answer reports its
 * count too, unless a newer count was already reported (see `takeTicket`).
 */
import {
  type InfiniteData,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import type { ClientFeatures, InboxMessage, InboxPage, InboxTarget } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import type { PlatformBridge } from "@/platform/bridge";

export const INBOX_PAGE_SIZE = 20;

/** The list's filter: one kind or all, and optionally unread only. */
export interface InboxFilter {
  kind: string | null;
  unread: boolean;
}

/**
 * Counts reach the core in the order their state was read, not the order
 * answers arrive: a list request takes its ticket when it starts, a write when
 * its answer arrives. A list refetch that started before a mark-read and
 * answers after it carries an older ticket, and its stale count is dropped.
 * Kept per bridge, so every instance and every test starts afresh.
 */
const tickets = new WeakMap<PlatformBridge, { issued: number; reported: number }>();

function ticketState(bridge: PlatformBridge) {
  let state = tickets.get(bridge);
  if (state === undefined) {
    state = { issued: 0, reported: 0 };
    tickets.set(bridge, state);
  }
  return state;
}

function takeTicket(bridge: PlatformBridge): number {
  const state = ticketState(bridge);
  state.issued += 1;
  return state.issued;
}

/** Tells the core the count the platform answered; a failure only delays the badge. */
function reportUnread(bridge: PlatformBridge, count: number, ticket = takeTicket(bridge)): void {
  const state = ticketState(bridge);
  if (ticket <= state.reported) return;
  state.reported = ticket;
  void bridge.events.setUnreadCount(count).catch(() => {});
}

/** The person's messages, newest first, page by page („Weitere laden“). */
export function useInboxList(filter: InboxFilter) {
  const { api, bridge } = useServices();
  return useInfiniteQuery({
    queryKey: queryKeys.inboxPage(filter.kind, filter.unread, INBOX_PAGE_SIZE),
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const ticket = takeTicket(bridge);
      const page = await unwrap(
        api.GET("/api/v1/inbox/", {
          params: {
            query: {
              limit: INBOX_PAGE_SIZE,
              offset: pageParam,
              ...(filter.kind !== null && { kind: filter.kind }),
              ...(filter.unread && { unread: true }),
            },
          },
        }),
      );
      reportUnread(bridge, page.unread_count, ticket);
      return page;
    },
    getNextPageParam: (last) => {
      const next = last.offset + last.count;
      return last.count > 0 && next < last.total ? next : undefined;
    },
    // The previous list stays while another filter loads.
    placeholderData: keepPreviousData,
  });
}

/** One message. The GET changes nothing; opening marks it read separately. */
export function useInboxMessage(id: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.inboxMessage(id ?? ""),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/inbox/{message_id}/", { params: { path: { message_id: id ?? "" } } }),
      ),
    enabled: id !== undefined,
  });
}

/** Changes one message in every cached list page, without a refetch. */
function patchLists(
  queryClient: ReturnType<typeof useQueryClient>,
  change: (message: InboxMessage) => InboxMessage | null,
) {
  queryClient.setQueriesData<InfiniteData<InboxPage>>(
    { queryKey: [...queryKeys.inbox, "page"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          messages: page.messages.flatMap((message) => change(message) ?? []),
        })),
      },
  );
}

/** Marks a message read or unread. */
export function useSetRead() {
  const { api, bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isRead }: { id: string; isRead: boolean }) =>
      unwrap(
        api.PATCH("/api/v1/inbox/{message_id}/", {
          params: { path: { message_id: id } },
          body: { is_read: isRead },
        }),
      ),
    onSuccess: (answer) => {
      reportUnread(bridge, answer.unread_count);
      queryClient.setQueryData(queryKeys.inboxMessage(answer.message.id), answer);
      patchLists(queryClient, (message) =>
        message.id === answer.message.id ? answer.message : message,
      );
      // Counts per kind and the unread filter come from the server.
      void queryClient.invalidateQueries({
        queryKey: [...queryKeys.inbox, "page"],
        refetchType: "none",
      });
    },
  });
}

/** Deletes a message. */
export function useDeleteMessage() {
  const { api, bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE("/api/v1/inbox/{message_id}/", { params: { path: { message_id: id } } })),
    onSuccess: (answer, id) => {
      reportUnread(bridge, answer.unread_count);
      queryClient.removeQueries({ queryKey: queryKeys.inboxMessage(id) });
      patchLists(queryClient, (message) => (message.id === id ? null : message));
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.inbox, "page"] });
    },
  });
}

/** „Alle gelesen“: every unread message read. */
export function useMarkAllRead() {
  const { api, bridge } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/inbox/mark-all-read/")),
    onSuccess: (answer) => {
      reportUnread(bridge, answer.unread_count);
      patchLists(queryClient, (message) => ({ ...message, is_read: true }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.inbox });
    },
  });
}

/** What the app knows when it decides where a message's link leads. */
export interface TargetContext {
  features: ClientFeatures | undefined;
  /** Ids of the tools the person is offered on the desktop; `null` while unknown. */
  toolIds: ReadonlySet<string> | null;
}

/**
 * The in-app route for a message's `target`, or `null` when the app cannot
 * open it itself (an unknown type, a switched-off view, a tool it is not
 * offered); then `link_url` opens in the browser.
 */
export function targetRoute(target: InboxTarget | null, context: TargetContext): string | null {
  if (target === null) return null;
  const on = (name: keyof ClientFeatures) => context.features?.[name] === true;
  const id = target.id !== null && target.id !== "" ? encodeURIComponent(target.id) : null;
  switch (target.type) {
    case "tool":
      return target.id !== null && context.toolIds?.has(target.id) === true ? `/tools/${id}` : null;
    case "conversation":
      // Chats sends a KI-Chat conversation on to its own view.
      return id !== null && on("chats") ? `/chats?c=${id}` : null;
    case "nib":
      return on("nib") ? "/nib" : null;
    case "learning_assistant":
      return on("learning_assistant") ? "/lernen" : null;
    case "app":
      return on("apps") ? "/apps" : null;
    case "run":
      return id !== null ? `/history/${id}` : null;
    case "inbox":
      return id !== null ? `/inbox?m=${id}` : "/inbox";
    default:
      return null;
  }
}
