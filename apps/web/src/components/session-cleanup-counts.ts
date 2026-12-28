import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { ListSessionCleanupsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";

/**
 * How many of the workspace's sessions the cleanup keeps track of, by state;
 * undefined while unknown, or for one who may not list them.
 */
export function useCleanupCounts():
  | ListSessionCleanupsResponse["counts"]
  | undefined {
  const { client } = useWerft();
  const lists = useHasPermission("session.workspace_list");
  const read = useQuery({
    queryKey: scopedKey(client, "session-cleanups", "counts"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/session-cleanups", {
          params: { query: { state: "deleted", limit: 1 } },
        }),
      ) as Promise<ListSessionCleanupsResponse>,
    enabled: lists,
  });
  return lists ? read.data?.counts : undefined;
}
