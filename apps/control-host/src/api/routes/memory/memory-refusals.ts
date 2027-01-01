import type { MemoryRefusalListService } from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { memoryRefusalsApi } from "../../definitions/memory/memory-refusals.ts";
import { serve } from "../../serve.ts";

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
  serve(router, memoryRefusalsApi, {
    listMemoryHarvestRefusals: ({ caller, params, query }) =>
      service.listMemoryHarvestRefusals(caller, params.id, query),
    listMemoryHeldRevisions: ({ caller, params, query }) =>
      service.listMemoryHeldRevisions(caller, params.id, query),
    getMemoryHeldRevision: ({ caller, params }) =>
      service.getMemoryHeldRevision(
        caller,
        params.id,
        params.document_id,
        params.revision,
      ),
    getMemoryIndex: ({ caller, params }) =>
      service.getMemoryIndex(caller, params.id),
    eraseMemoryRevision: ({ caller, params }) =>
      service.eraseMemoryRevision(
        caller,
        params.id,
        params.document_id,
        params.revision,
      ),
  });
}
