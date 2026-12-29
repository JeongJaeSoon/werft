import {
  listAnswerChecksResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { AnswerCheckService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

export function registerAnswerCheckRoutes(
  router: ApiRouter,
  service: AnswerCheckService,
) {
  apiRoute(router, "listAnswerChecks", async (context) => {
    const { id } = requireParams(context, sessionIdParamsSchema);
    const listed = await mapped(() => service.list(context.get("caller"), id));
    return jsonWithSchema(context, listAnswerChecksResponseSchema, listed);
  });
}
