import { type ApiClient, unwrap } from "@werft-ai/client";
import { scopedKey } from "../api/queries.ts";

export const appsKey = (client: ApiClient, workspaceId: string) =>
  scopedKey(client, "workspace", workspaceId, "github-apps");

/** The workspace's GitHub Apps as stored; only its admins read these. */
export const gitHubAppsQuery = (client: ApiClient, workspaceId: string) => ({
  queryKey: appsKey(client, workspaceId),
  queryFn: () =>
    unwrap(
      client.GET("/v1/workspaces/{id}/github-apps", {
        params: { path: { id: workspaceId } },
      }),
    ),
});
