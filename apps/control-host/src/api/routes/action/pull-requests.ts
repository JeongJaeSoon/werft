import {
  adminClosePullRequestsRequestSchema,
  adminClosePullRequestsResponseSchema,
  commentPullRequestRequestSchema,
  commentPullRequestResponseSchema,
  endSessionPushRequestSchema,
  listPullRequestsResponseSchema,
  listSessionPushesResponseSchema,
  openPullRequestRequestSchema,
  openPullRequestResponseSchema,
  pullRequestParamsSchema,
  sessionIdParamsSchema,
  sessionPushParamsSchema,
  updatePullRequestRequestSchema,
  updatePullRequestResponseSchema,
} from "@werft-ai/contracts";
import type { PullRequestService, SessionPushList } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { actorOf, requireParams } from "../errors.ts";

/** What a session pushed, and the pull requests of its branches. */
export function registerPullRequestRoutes(
  router: ApiRouter,
  service: PullRequestService,
  pushes: SessionPushList,
) {
  apiRoute(router, "listSessionPushes", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const listed = await pushes.list(context.get("caller"), params.id);
    return jsonWithSchema(context, listSessionPushesResponseSchema, listed);
  });

  apiRoute(router, "endSessionPush", async (context) => {
    const params = requireParams(context, sessionPushParamsSchema);
    const body = await parseJsonBody(context, endSessionPushRequestSchema);
    const listed = await pushes.end(
      actorOf(context),
      { sessionId: params.id, pushId: params.push_id },
      body,
    );
    return jsonWithSchema(context, listSessionPushesResponseSchema, listed);
  });

  apiRoute(router, "listPullRequests", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const listed = await service.list(actorOf(context), params.id);
    return jsonWithSchema(context, listPullRequestsResponseSchema, listed);
  });

  apiRoute(router, "openPullRequest", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const opened = await service.open(actorOf(context), params.id, {
      readBody: () => parseJsonBody(context, openPullRequestRequestSchema),
    });
    return jsonWithSchema(
      context,
      openPullRequestResponseSchema,
      opened,
      opened.created ? 201 : 200,
    );
  });

  apiRoute(router, "updatePullRequest", async (context) => {
    const params = requireParams(context, pullRequestParamsSchema);
    const updated = await service.update(
      actorOf(context),
      params.id,
      params.number,
      {
        readBody: () => parseJsonBody(context, updatePullRequestRequestSchema),
      },
    );
    return jsonWithSchema(context, updatePullRequestResponseSchema, updated);
  });

  apiRoute(router, "commentPullRequest", async (context) => {
    const params = requireParams(context, pullRequestParamsSchema);
    const commented = await service.comment(
      actorOf(context),
      params.id,
      params.number,
      {
        readBody: () => parseJsonBody(context, commentPullRequestRequestSchema),
      },
    );
    return jsonWithSchema(
      context,
      commentPullRequestResponseSchema,
      commented,
      commented.comment.created ? 201 : 200,
    );
  });

  apiRoute(router, "adminCloseSessionPullRequests", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const body = await parseJsonBody(
      context,
      adminClosePullRequestsRequestSchema,
    );
    const closed = await service.closeForAdmin(
      actorOf(context),
      params.id,
      body.justification,
      body.urls,
    );
    return jsonWithSchema(
      context,
      adminClosePullRequestsResponseSchema,
      closed,
    );
  });
}
