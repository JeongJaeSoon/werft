import {
  deleteSlackSecretResponseSchema,
  putSlackConfigTokenResponseSchema,
  putSlackSecretRequestSchema,
  slackConfigTokenSummarySchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type { Context } from "hono";
import type { SlackSecretService } from "../../../wiring/chat-slack.ts";
import {
  type ApiEnvironment,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

function lowercaseWorkspaceId(context: Context<ApiEnvironment>): string {
  return requireParams(context, workspaceParamsSchema).id.toLowerCase();
}

export function registerSlackSecretRoutes(
  router: ApiRouter,
  service: SlackSecretService,
) {
  apiRoute(router, "getSlackConfigToken", async (context) => {
    const summary = await service.describeConfigToken(
      context.get("caller"),
      lowercaseWorkspaceId(context),
    );
    return jsonWithSchema(context, slackConfigTokenSummarySchema, summary);
  });

  apiRoute(router, "putSlackConfigToken", async (context) => {
    const set = await service.setConfigToken(
      context.get("caller"),
      lowercaseWorkspaceId(context),
      async () =>
        (await parseJsonBody(context, putSlackSecretRequestSchema)).value,
    );
    return jsonWithSchema(context, putSlackConfigTokenResponseSchema, set);
  });

  apiRoute(router, "deleteSlackConfigToken", async (context) => {
    const deleted = await service.deleteConfigToken(
      context.get("caller"),
      lowercaseWorkspaceId(context),
    );
    return jsonWithSchema(context, deleteSlackSecretResponseSchema, deleted);
  });
}
