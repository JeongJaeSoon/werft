import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { useCan } from "../auth/guard.tsx";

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
  const enabled = useCan("sessions:read");
  const read = useQuery({ ...inboxProposalsQuery(client), enabled });
  return {
    items: read.isError ? [] : (read.data?.items ?? []),
    more: !read.isError && Boolean(read.data?.next_cursor),
    error: read.error,
    retry: () => void read.refetch(),
    // A read that is off stays pending for good.
    known: !enabled || !read.isPending,
  };
}
