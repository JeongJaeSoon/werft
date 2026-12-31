import {
  agentIdParamsSchema,
  dmTaskDraftParamsSchema,
  listTeamThreadsQuerySchema,
  listTeamThreadsResponseSchema,
  postTeamTalkMessageRequestSchema,
  postTeamTalkMessageResponseSchema,
  readTeamTalkQuerySchema,
  readTeamTalkResponseSchema,
  startDmTaskDraftRequestSchema,
  startDmTaskDraftResponseSchema,
} from "@werft-ai/contracts";
import type { TeamTalkService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requestTimeZone, requireParams, requireQuery } from "../errors.ts";

export function registerTeamTalkRoutes(
  router: ApiRouter,
  service: TeamTalkService,
) {
  apiRoute(router, "readTeamTalk", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, readTeamTalkQuerySchema);
    const talk = await service.read(context.get("caller"), params.id, query);
    return jsonWithSchema(context, readTeamTalkResponseSchema, talk);
  });

  apiRoute(router, "listTeamThreads", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listTeamThreadsQuerySchema);
    const page = await service.threads(context.get("caller"), params.id, query);
    return jsonWithSchema(context, listTeamThreadsResponseSchema, page);
  });

  apiRoute(router, "postTeamTalkMessage", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const posted = await service.post(
      context.get("caller"),
      params.id,
      () => parseJsonBody(context, postTeamTalkMessageRequestSchema),
      requestTimeZone(context).timeZone,
    );
    return jsonWithSchema(
      context,
      postTeamTalkMessageResponseSchema,
      posted,
      201,
    );
  });

  apiRoute(router, "startTeamTalkTaskDraft", async (context) => {
    const params = requireParams(context, dmTaskDraftParamsSchema);
    const started = await service.startTaskDraft(
      context.get("caller"),
      params.id,
      params.turn_id,
      () => parseJsonBody(context, startDmTaskDraftRequestSchema),
    );
    return jsonWithSchema(
      context,
      startDmTaskDraftResponseSchema,
      started,
      202,
    );
  });
}
