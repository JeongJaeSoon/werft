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
  DmTalkItem,
  ListDmThreadsResponse,
  MoveDmMessageResponse,
  ReadDmTalkResponse,
} from "@werft-ai/contracts";
import { consoleFramesKey } from "@werft-ai/core";
import { CONSOLE_COVER_MS, type TalkFrame, useWerft } from "@werft-ai/react";
import type { MoveTo } from "@werft-ai/react/blocks";
import { useEffect, useRef } from "react";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import {
  type RosterState,
  rosterState,
  type UsedAgent,
} from "../components/agent-state.tsx";
import {
  DM_REFETCH_MS,
  mirrorPending,
  refetchWhileOpen,
  sendFailure,
} from "./dm-state.ts";

// A person's own DM with an agent as one talk, and the threads its work is in.

/** What the talk's screens show of whom the person talks with: an agent, or their assistant. */
export type TalkAgent = Pick<
  UsedAgent,
  "id" | "name" | "character" | "awaiting_budget" | "emergency_stop"
>;

type ThreadPage = ListDmThreadsResponse;

const inWork = (pages: readonly ThreadPage[]) =>
  pages.some((page) =>
    page.items.some(
      ({ group, open }) => open || group === "waiting" || group === "working",
    ),
  );

// A read that may yet succeed is tried again: with no work going on, nothing
// else would ask for what it missed.
const paceOf = (open: boolean, error: unknown) =>
  refetchWhileOpen(
    open || (error !== null && sendFailure(error) === "retry"),
    error,
  );

/** The pace of what is open of the talk: word of it may be missed at rest too. */
export function openPace(open: boolean, error: unknown) {
  const pace = paceOf(open, error);
  return pace === false && error === null ? CONSOLE_COVER_MS : pace;
}

interface PageOfTalk<Item> {
  items: Item[];
  next_cursor: string | null;
}
type SaidAt = Pick<DmTalkItem, "id" | "sent_at">;
type PageQuery = { cursor?: string; limit?: number };

/** A page of a talk, and the message it was first read from. */
export type FromItsFirst<Page> = Page & { readonly from?: SaidAt };
type TalkPage = FromItsFirst<ReadDmTalkResponse>;

const readTalk = async (client: ApiClient, agentId: string, query: PageQuery) =>
  (await unwrap(
    client.GET("/v1/agents/{id}/dm/talk", {
      params: { path: { id: agentId }, query },
    }),
  )) as ReadDmTalkResponse;

/**
 * The newest page again, still from the message it began with: what was said
 * since takes nothing the reader has in view back behind the earlier ones.
 */
export async function newestOfTalk<
  Item extends SaidAt,
  Page extends PageOfTalk<Item>,
>(
  read: (query: PageQuery) => Promise<Page & PageOfTalk<Item>>,
  shown: FromItsFirst<Page & PageOfTalk<Item>> | undefined,
): Promise<FromItsFirst<Page>> {
  const first = shown?.from ?? shown?.items[0];
  if (shown === undefined || first === undefined) return read({});
  const limit = Math.min(Math.max(50, shown.items.length + 10), 100);
  const newest = await read({ limit });
  let { items, next_cursor } = newest;
  while (
    next_cursor !== null &&
    items.every(({ id }) => id !== first.id) &&
    (items[0]?.sent_at ?? "") >= first.sent_at
  ) {
    const before = await read({ limit, cursor: next_cursor });
    items = [...before.items, ...items];
    next_cursor = before.next_cursor;
  }
  // The one it began with may be gone, and may come back.
  const start = items.findIndex(
    ({ id, sent_at }) =>
      sent_at > first.sent_at ||
      (sent_at === first.sent_at &&
        (id === first.id || shown.items.some((item) => item.id === id))),
  );
  return shown.next_cursor === null || start < 0
    ? { ...newest, items, next_cursor }
    : {
        ...newest,
        items: items.slice(start),
        next_cursor: shown.next_cursor,
        from: { id: first.id, sent_at: first.sent_at },
      };
}

/** The talk, the newest page first; each page is oldest first. */
export function useDmTalk(agentId: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const queryKey = scopedKey(client, "dm-messages", agentId);
  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) =>
      pageParam === null
        ? newestOfTalk<DmTalkItem, ReadDmTalkResponse>(
            (query) => readTalk(client, agentId, query),
            queryClient.getQueryData<{ pages: TalkPage[] }>(queryKey)?.pages[0],
          )
        : readTalk(client, agentId, { cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: (query) => {
      const pages = query.state.data?.pages ?? [];
      return openPace(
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
 * threads again too, at most once a pace. The talk and the open thread are
 * read with them on word of the talk itself, and of a resting thread's work:
 * what that says on its own changes nothing in the list.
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
    const listed = scopedKey(client, "dm-topics", agentId);
    let pace: ReturnType<typeof setTimeout> | undefined;
    let more = false;
    let talkToo = false;
    const reread = () => {
      if (talkToo)
        for (const read of ["dm-messages", "dm-topic"])
          void queryClient.invalidateQueries({
            queryKey: scopedKey(client, read, agentId),
          });
      more = false;
      talkToo = false;
      pace = setTimeout(() => {
        pace = undefined;
        if (more) reread();
      }, DM_REFETCH_MS);
      void queryClient.invalidateQueries({ queryKey: listed });
    };
    const rests = (sessionId: unknown) =>
      queryClient
        .getQueryData<{ pages: ThreadPage[] }>(listed)
        ?.pages.some((page) =>
          page.items.some(
            ({ group, session }) =>
              group === "resting" && session?.id === sessionId,
          ),
        ) ?? false;
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== "updated" ||
        event.action.type !== "success" ||
        !partialMatchKey(event.query.queryKey, frames)
      )
        return;
      const of = event.query.queryKey.at(-1);
      if (of === "talk") {
        const { agentId: told } = event.query.state.data as TalkFrame;
        if (told !== agentId) return;
      }
      talkToo ||= of === "talk" || of === "resync" || rests(of);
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
  // The agents' list says how its work stands, by a read of its own.
  const stand = threads?.pages
    .flatMap(({ items }) =>
      items.map(({ id, group, session }) => `${id} ${group} ${session?.state}`),
    )
    .sort()
    .join();
  const stood = useRef(stand);
  useEffect(() => {
    if (stood.current !== undefined && stood.current !== stand)
      void queryClient.invalidateQueries(agentsQuery(client));
    stood.current = stand;
  }, [stand, client, queryClient]);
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
 * What the agent is at in this talk, beside its name: a stop or a budget of 0,
 * then what the talk's own threads are at, and never its work elsewhere. Null
 * until the threads are read. They are listed with those waiting first, then
 * those at work, so the pages read tell of the rest unless all they have at
 * work is in the background: then the next one is read too.
 */
export function useTalkStanding(agent: UsedAgent): RosterState | null {
  const { data, hasNextPage, isFetching, fetchNextPage } = useDmThreads(
    agent.id,
  );
  const threads = data?.pages.flatMap(({ items }) => items);
  const working = threads?.filter(({ group }) => group === "working") ?? [];
  const at: RosterState | null =
    threads === undefined
      ? null
      : threads[0]?.group === "waiting"
        ? "wait"
        : working.some(({ session }) => session?.state !== "background")
          ? "run"
          : working.length > 0
            ? "background"
            : "idle";
  const more =
    at === "background" &&
    threads?.at(-1)?.group === "working" &&
    hasNextPage &&
    !isFetching;
  useEffect(() => {
    if (more) void fetchNextPage();
  }, [more, fetchNextPage]);
  const held = rosterState(agent);
  return held === "stop" || held === "budget" ? held : at;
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

const TALK_READS = [
  "dm-messages",
  "dm-topics",
  "dm-topic",
  "team-talk",
  "team-threads",
];

/** Reads what is said with the agent again, alone and with its team, and the threads. */
export const talkChanged = (
  queryClient: QueryClient,
  client: ApiClient,
  agentId: string,
) =>
  Promise.all(
    TALK_READS.map((read) =>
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
