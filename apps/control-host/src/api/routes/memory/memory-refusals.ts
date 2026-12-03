import {
  agentIdParamsSchema,
  listMemoryHarvestRefusalsQuerySchema,
  listMemoryHarvestRefusalsResponseSchema,
} from "@werft-ai/contracts";
import type { MemoryRefusalListService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerMemoryRefusalRoutes(
  router: ApiRouter,
  service: Pick<MemoryRefusalListService, "listMemoryHarvestRefusals">,
) {
  apiRoute(router, "listMemoryHarvestRefusals", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listMemoryHarvestRefusalsQuerySchema);
    const page = await mapped(() =>
      service.listMemoryHarvestRefusals(
        context.get("caller"),
        params.id,
        query,
      ),
    );
    return jsonWithSchema(
      context,
      listMemoryHarvestRefusalsResponseSchema,
      page,
    );
  });
}
