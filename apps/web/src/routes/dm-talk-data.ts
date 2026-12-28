import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  AgentListItem,
  ListDmThreadsResponse,
  MoveDmMessageResponse,
  ReadDmTalkResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import type { MoveTo } from "@werft-ai/react/blocks";
import { scopedKey } from "../api/queries.ts";
import { mirrorPending, refetchWhileOpen } from "./dm-state.ts";

// A person's own DM with an agent as one talk, and the threads its work is in.

/** What the talk's screens show of whom the person talks with: an agent, or their assistant. */
export type TalkAgent = Pick<
  AgentListItem,
  "id" | "name" | "character" | "awaiting_budget" | "emergency_stop"
>;

type ThreadPage = ListDmThreadsResponse;

const inWork = (pages: readonly ThreadPage[]) =>
  pages.some((page) =>
    page.items.some(({ group, open }) => open || group !== "resting"),
  );

/** The talk, the newest page first; each page is oldest first. */
export function useDmTalk(agentId: string) {
  const { client } = useWerft();
  return useInfiniteQuery({
    queryKey: scopedKey(client, "dm-messages", agentId),
    queryFn: async ({ pageParam }) =>
      (await unwrap(
        client.GET("/v1/agents/{id}/dm/talk", {
          params: {
            path: { id: agentId },
            query: pageParam === null ? {} : { cursor: pageParam },
          },
        }),
      )) as ReadDmTalkResponse,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: (query) => {
      const pages = query.state.data?.pages ?? [];
      return refetchWhileOpen(
        (pages[0]?.open ?? false) ||
          pages.some(
            (page) =>
              mirrorPending(
                page.items.flatMap((item) =>
                  item.kind === "message" ? [item] : [],
                ),
              ) ||
              page.items.some(
                (item) =>
                  item.kind === "answer" &&
                  item.sent_files?.some(({ state }) => state === "preparing"),
              ),
          ),
        query.state.error,
      );
    },
  });
}

const readThreads = async (
  client: ApiClient,
  agentId: string,
  query: { cursor?: string; topic_id?: string; session_id?: string },
) =>
  (await unwrap(
    client.GET("/v1/agents/{id}/dm/threads", {
      params: { path: { id: agentId }, query },
    }),
  )) as ThreadPage;

/** The talk's threads, in the order they are listed. */
export function useDmThreads(agentId: string, enabled = true) {
  const { client } = useWerft();
  return useInfiniteQuery({
    enabled,
    queryKey: scopedKey(client, "dm-topics", agentId),
    queryFn: ({ pageParam }) =>
      readThreads(client, agentId, pageParam ? { cursor: pageParam } : {}),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: (query) =>
      refetchWhileOpen(
        inWork(query.state.data?.pages ?? []),
        query.state.error,
      ),
  });
}

/** One thread of the talk by itself, or by the session its work is in; null for none. */
export function useDmThread(
  agentId: string | null,
  of: { readonly topicId: string } | { readonly sessionId: string } | null,
  enabled = true,
) {
  const { client } = useWerft();
  const query =
    of === null
      ? {}
      : "topicId" in of
        ? { topic_id: of.topicId }
        : { session_id: of.sessionId };
  return useQuery({
    queryKey: scopedKey(client, "dm-topics", agentId ?? "", query),
    queryFn: async () => {
      const page = await readThreads(client, agentId ?? "", query);
      return page.items[0] ?? null;
    },
    enabled: enabled && agentId !== null && of !== null,
    refetchInterval: ({ state }) =>
      refetchWhileOpen(
        state.data
          ? inWork([{ items: [state.data], next_cursor: null }])
          : false,
        state.error,
      ),
  });
}

/**
 * The thread open beside the talk: the list's own row, or read by itself while
 * the list has not come to it. Not `enabled`, only what the screen has read.
 */
export function useOpenThread(
  agentId: string,
  topicId: string | null,
  enabled = true,
) {
  const listed = useDmThreads(agentId, enabled)
    .data?.pages.flatMap((page) => page.items)
    .find(({ id }) => id === topicId);
  const alone = useDmThread(
    agentId,
    listed || topicId === null ? null : { topicId },
    enabled,
  );
  return { thread: listed ?? alone.data, alone };
}

/** Reads the talk and its threads again. */
export const talkChanged = (
  queryClient: QueryClient,
  client: ApiClient,
  agentId: string,
) =>
  Promise.all(
    ["dm-messages", "dm-topics", "dm-topic"].map((read) =>
      queryClient.invalidateQueries({
        queryKey: scopedKey(client, read, agentId),
      }),
    ),
  );

/** Moves one of the reader's messages; what it shows is read again either way. */
export function useMoveDmMessage(agentId: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      messageId,
      from,
      to,
    }: {
      readonly messageId: string;
      /** The thread it is in; null while it is in none. */
      readonly from: string | null;
      readonly to: MoveTo;
    }) =>
      (await unwrap(
        client.POST("/v1/agents/{id}/dm/messages/{message_id}/move", {
          params: { path: { id: agentId, message_id: messageId } },
          body: {
            from_topic_id: from,
            to:
              to.kind === "thread"
                ? { kind: to.kind, topic_id: to.topicId }
                : to,
          },
        }),
      )) as MoveDmMessageResponse,
    onSettled: () => talkChanged(queryClient, client, agentId),
  });
}
