import { listRepositoryDockerNoticesResponseSchema } from "@werft-ai/contracts";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";

export function registerRepositoryDockerNoticeRoutes(
  router: ApiRouter,
  noticesFor: (
    workspaceId: string,
    userId: string,
  ) => PromiseLike<
    readonly {
      agentId: string;
      agentName: string;
      repositoryId: string;
      notifiedAt: Date;
    }[]
  >,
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
