import {
  agentIdParamsSchema,
  getAgentSpokeFirstResponseSchema,
} from "@werft-ai/contracts";
import type { SpokeFirstService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerSpokeFirstRoutes(
  router: ApiRouter,
  service: SpokeFirstService,
) {
  apiRoute(router, "getAgentSpokeFirst", async (context) =>
    jsonWithSchema(
      context,
      getAgentSpokeFirstResponseSchema,
      await service.getAgentSpokeFirst(
        context.get("caller"),
        requireParams(context, agentIdParamsSchema).id,
      ),
    ),
  );
}
