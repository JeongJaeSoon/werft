import { listRepositoryDockerNoticesResponseSchema } from "@werft-ai/contracts";
import type { repositoryDockerNoticesFor } from "@werft-ai/db";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";

export function registerRepositoryDockerNoticeRoutes(
  router: ApiRouter,
  noticesFor: (
    workspaceId: string,
    userId: string,
  ) => Promise<Awaited<ReturnType<typeof repositoryDockerNoticesFor>>>,
) {
  apiRoute(router, "listRepositoryDockerNotices", async (context) => {
    const caller = context.get("caller");
    const userId = caller.actor?.userId;
    const notices = userId ? await noticesFor(caller.ownerId, userId) : [];
    return jsonWithSchema(context, listRepositoryDockerNoticesResponseSchema, {
      items: notices.map((notice) => ({
        agent_id: notice.agentId,
        agent_name: notice.agentName,
        repository_id: notice.repositoryId,
        notified_at: notice.notifiedAt.toISOString(),
      })),
    });
  });
}
