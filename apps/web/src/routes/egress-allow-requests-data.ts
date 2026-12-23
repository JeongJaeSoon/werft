import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type { ListEgressAllowRequestsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";

export const LIST_REQUESTS = "/v1/workspace/egress-allow-requests";

/** Every read of the workspace's requests, the count beside the menu among them. */
export const egressAllowRequestsKey = (client: ApiClient) =>
  scopedKey(client, "egress-allow-requests");

/** An IPv6 address in brackets, so its port reads apart from it. */
export const addressOf = (host: string, port: number) =>
  `${host.includes(":") ? `[${host}]` : host}:${port}`;

export function openEgressRequestsQuery(client: ApiClient, enabled: boolean) {
  return queryOptions({
    queryKey: [...egressAllowRequestsKey(client), "open-count"],
    queryFn: () =>
      unwrap(
        client.GET(LIST_REQUESTS, {
          params: { query: { state: "open", limit: 1 } },
        }),
      ) as Promise<ListEgressAllowRequestsResponse>,
    enabled,
    retry: false,
  });
}

/**
 * How many requests are open, for the workspace managers only: they are the
 * ones who decide, and anyone else asks for nothing.
 */
export function useOpenEgressRequestCount(): number {
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const count = useQuery({
    ...openEgressRequestsQuery(client, manages),
    select: (page) => page.open_count,
  });
  // A failed refetch keeps the old count, which may no longer hold.
  return manages && !count.isError ? (count.data ?? 0) : 0;
}
