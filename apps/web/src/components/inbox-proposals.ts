import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { useCan, useMe } from "../auth/guard.tsx";

export const inboxProposalsKey = (client: ApiClient) =>
  scopedKey(client, "inbox-proposals");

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
    // An older server lists what the reader may not view, with nothing in it.
    items: (read.data?.items ?? []).filter((item) => !item.withheld),
    more: Boolean(read.data?.next_cursor),
    error: read.error,
    retry: () => void read.refetch(),
    known: !enabled || read.isSuccess,
  };
}
