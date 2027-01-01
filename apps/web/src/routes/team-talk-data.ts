import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ListTeamThreadsResponse,
  ReadSessionConversationResponse,
  ReadTeamTalkResponse,
  TeamTalkItem,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { retryWaitMs } from "./dm-state.ts";
import { type FromItsFirst, newestOfTalk } from "./dm-talk-data.ts";

// What an agent and the team that manages it say to each other. Others write
// in it too and no stream tells of it, so it is read again while it is in
// sight; a page out of sight reads nothing.

/** How often the talk is read again while it is in sight. */
export const TEAM_TALK_MS = 5_000;
/** The same while the agent is to answer a message of it. */
export const TEAM_ANSWER_MS = 2_000;

/**
 * Null for a reader it is not open to, or no more: what they had read is then
 * gone with it. A read that did not get through throws and keeps what there is.
 */
async function unlessClosed<T>(read: Promise<unknown>): Promise<T | null> {
  try {
    return (await read) as T;
  } catch (error) {
    if (isApiError(error, "NOT_FOUND") || isApiError(error, "FORBIDDEN"))
      return null;
    throw error;
  }
}

const paceOf = (error: unknown, pace: number) =>
  error === null ? pace : retryWaitMs(error);

type TalkPage = FromItsFirst<ReadTeamTalkResponse>;

/** The talk, the newest page first, each oldest first; its first page is null when it is closed to the reader. */
export function useTeamTalk(agentId: string, enabled = true) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const queryKey = scopedKey(client, "team-talk", agentId);
  const read = async (query: { cursor?: string; limit?: number }) =>
    (await unwrap(
      client.GET("/v1/agents/{id}/team-talk", {
        params: { path: { id: agentId }, query },
      }),
    )) as ReadTeamTalkResponse;
  return useInfiniteQuery({
    enabled,
    queryKey,
    queryFn: ({ pageParam }) =>
      unlessClosed<TalkPage>(
        pageParam === null
          ? newestOfTalk<TeamTalkItem, ReadTeamTalkResponse>(
              read,
              queryClient.getQueryData<{ pages: (TalkPage | null)[] }>(queryKey)
                ?.pages[0] ?? undefined,
            )
          : read({ cursor: pageParam }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page?.next_cursor ?? null,
    refetchInterval: ({ state }) => {
      const newest = state.data?.pages[0];
      return newest === null
        ? false
        : paceOf(state.error, newest?.open ? TEAM_ANSWER_MS : TEAM_TALK_MS);
    },
  });
}

/** The threads of the talk and of the channels the reader sees, in the order they are listed. */
export function useTeamThreads(agentId: string, enabled = true) {
  const { client } = useWerft();
  return useInfiniteQuery({
    enabled,
    queryKey: scopedKey(client, "team-threads", agentId),
    queryFn: ({ pageParam }) =>
      unlessClosed<ListTeamThreadsResponse>(
        unwrap(
          client.GET("/v1/agents/{id}/team-talk/threads", {
            params: {
              path: { id: agentId },
              query: pageParam ? { cursor: pageParam } : {},
            },
          }),
        ),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page?.next_cursor ?? null,
    refetchInterval: ({ state }) =>
      state.data?.pages[0] === null ? false : paceOf(state.error, TEAM_TALK_MS),
  });
}

/** The threads read so far. */
export const useTeamThreadRows = (agentId: string) =>
  (useTeamThreads(agentId).data?.pages ?? []).flatMap(
    (page) => page?.items ?? [],
  );

/**
 * The conversation a session's work was asked for in, and the threads before
 * and after it; null for a session the reader does not see.
 */
export function useSessionConversation(
  sessionId: string | null,
  enabled = true,
) {
  const { client } = useWerft();
  return useQuery({
    // Under the session, so that what reads it again reads this too.
    queryKey: scopedKey(client, "session-conversation", sessionId ?? ""),
    queryFn: () =>
      unlessClosed<ReadSessionConversationResponse>(
        unwrap(
          client.GET("/v1/sessions/{id}/conversation", {
            params: { path: { id: sessionId ?? "" } },
          }),
        ),
      ),
    enabled: enabled && sessionId !== null,
  });
}

/**
 * Whether the reader is in the talk the agent has with its team. Only who is
 * inside the agent is given its `summary`, and the talk is theirs.
 */
export const hasTeamTalk = (agent: { readonly id: string }): boolean =>
  "summary" in agent && Boolean(agent.summary);

/** Where the talk with the agent opens: with its team, for who is in that. */
export const talkAddress = (agent: { readonly id: string }) =>
  ({
    to: "/dm/$agentId",
    params: { agentId: agent.id },
    search: (hasTeamTalk(agent) ? { tab: "team" } : {}) as { tab?: "team" },
  }) as const;

/** Reads again where sessions go on from and to. */
export const conversationsChanged = (client: ApiClient) => ({
  queryKey: scopedKey(client, "session-conversation"),
});
