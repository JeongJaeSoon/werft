import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { shownOnly } from "../api/conversation-lists.ts";
import { scopedKey } from "../api/queries.ts";
import { useCan, useMe } from "../auth/guard.tsx";

export const inboxProposalsKey = (client: ApiClient) =>
  scopedKey(client, "inbox-proposals");

/** The most a goal's first line runs to and still is a name, not a sentence. */
const NAME_MAX = 60;

/**
 * What a proposal's task says past its title, which is the goal's first line.
 * All of the goal where that line is all there is, or is too long for the one
 * line a title is shown on.
 */
export function goalPastTitle({
  title,
  goal,
}: {
  readonly title: string | null;
  readonly goal: string | null;
}): string {
  const name = title ?? "";
  const all = goal ?? "";
  return (name.length <= NAME_MAX && all.slice(name.length).trim()) || all;
}

/** The agent's open proposals as its Proposals tab lists them. */
export const proposalsKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-task-proposals", agentId);

export function inboxProposalsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: inboxProposalsKey(client),
    queryFn: () => unwrap(client.GET("/v1/task-proposals")),
    refetchInterval: 30_000,
    retry: false,
  });
}

/** The session proposals the inbox lists, the server's first page. */
export function useInboxProposals() {
  const { client } = useWerft();
  const person = useMe()?.principal.kind === "user";
  const enabled = useCan("sessions:read") && person;
  const read = useQuery({ ...inboxProposalsQuery(client), enabled });
  // A failed read again leaves what was read before.
  return {
    items: read.data ? shownOnly(read.data).items : [],
    more: Boolean(read.data?.next_cursor),
    error: read.error,
    retry: () => void read.refetch(),
    known: !enabled || read.isSuccess,
  };
}
