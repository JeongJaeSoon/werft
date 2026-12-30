import {
  partialMatchKey,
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
import { consoleFramesKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import type { MoveTo } from "@werft-ai/react/blocks";
import { useEffect } from "react";
import { scopedKey } from "../api/queries.ts";
import {
  DM_REFETCH_MS,
  mirrorPending,
  refetchWhileOpen,
  sendFailure,
} from "./dm-state.ts";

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

// A read that may yet succeed is tried again: with no work going on, nothing
// else would ask for what it missed.
const paceOf = (open: boolean, error: unknown) =>
  refetchWhileOpen(
    open || (error !== null && sendFailure(error) === "retry"),
    error,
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
      return paceOf(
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
      paceOf(inWork(query.state.data?.pages ?? []), query.state.error),
  });
}

/**
 * A thread's work answers and asks after the talk's own turn has ended. So
 * the talk is read again when the threads change, and the threads when
 * something is said or a turn of the talk ends: either read may have been
 * answered before what the other one shows. A resting thread's session may
 * go on by itself, so the console stream's word of any session reads the
 * threads again too, at most once a pace.
 */
export function useTalkInStep(agentId: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const newest = useDmTalk(agentId).data?.pages[0];
  const said = newest && `${newest.open} ${newest.items.at(-1)?.id}`;
  const read = newest !== undefined;
  const threads = useDmThreads(agentId).data;
  useEffect(() => {
    const frames = consoleFramesKey(client);
    let pace: ReturnType<typeof setTimeout> | undefined;
    let more = false;
    const reread = () => {
      more = false;
      pace = setTimeout(() => {
        pace = undefined;
        if (more) reread();
      }, DM_REFETCH_MS);
      void queryClient.invalidateQueries({
        queryKey: scopedKey(client, "dm-topics", agentId),
      });
    };
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== "updated" ||
        event.action.type !== "success" ||
        !partialMatchKey(event.query.queryKey, frames)
      )
        return;
      if (pace === undefined) reread();
      else more = true;
    });
    return () => {
      stop();
      clearTimeout(pace);
    };
  }, [client, queryClient, agentId]);
  // Again once the talk's first read is in: it cannot be cut short before.
  useEffect(() => {
    if (threads === undefined || !read) return;
    void queryClient.invalidateQueries({
      queryKey: scopedKey(client, "dm-messages", agentId),
    });
  }, [threads, read, client, queryClient, agentId]);
  useEffect(() => {
    if (said === undefined) return;
    void queryClient.invalidateQueries({
      queryKey: scopedKey(client, "dm-topics", agentId),
    });
  }, [said, client, queryClient, agentId]);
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
