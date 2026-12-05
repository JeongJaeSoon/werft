import {
  agentIdParamsSchema,
  eraseMemoryRevisionParamsSchema,
  eraseMemoryRevisionResponseSchema,
  listMemoryHarvestRefusalsQuerySchema,
  listMemoryHarvestRefusalsResponseSchema,
  listMemoryHeldRevisionsQuerySchema,
  listMemoryHeldRevisionsResponseSchema,
  memoryHeldRevisionParamsSchema,
  memoryHeldRevisionResponseSchema,
  memoryIndexResponseSchema,
} from "@werft-ai/contracts";
import type { MemoryRefusalListService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerMemoryRefusalRoutes(
  router: ApiRouter,
  service: Pick<
    MemoryRefusalListService,
    | "listMemoryHarvestRefusals"
    | "listMemoryHeldRevisions"
    | "getMemoryHeldRevision"
    | "getMemoryIndex"
    | "eraseMemoryRevision"
  >,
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

  apiRoute(router, "listMemoryHeldRevisions", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listMemoryHeldRevisionsQuerySchema);
    const page = await mapped(() =>
      service.listMemoryHeldRevisions(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(context, listMemoryHeldRevisionsResponseSchema, page);
  });

  apiRoute(router, "getMemoryHeldRevision", async (context) => {
    const params = requireParams(context, memoryHeldRevisionParamsSchema);
    const held = await mapped(() =>
      service.getMemoryHeldRevision(
        context.get("caller"),
        params.id,
        params.document_id,
        params.revision,
      ),
    );
    return jsonWithSchema(context, memoryHeldRevisionResponseSchema, held);
  });

  apiRoute(router, "getMemoryIndex", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const index = await mapped(() =>
      service.getMemoryIndex(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, memoryIndexResponseSchema, index);
  });

  apiRoute(router, "eraseMemoryRevision", async (context) => {
    const params = requireParams(context, eraseMemoryRevisionParamsSchema);
    const erased = await mapped(() =>
      service.eraseMemoryRevision(
        context.get("caller"),
        params.id,
        params.document_id,
        params.revision,
      ),
    );
    return jsonWithSchema(context, eraseMemoryRevisionResponseSchema, erased);
  });
}
