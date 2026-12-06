import {
  agentIdParamsSchema,
  agentMemoryAccessResponseSchema,
  memoryCeilingSchema,
  putAgentMemoryAccessRequestSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type { MemoryAccessService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

export function registerMemoryAccessRoutes(
  router: ApiRouter,
  service: MemoryAccessService,
) {
  apiRoute(router, "getAgentMemoryAccess", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const access = await mapped(() =>
      service.getAgentMemoryAccess(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, agentMemoryAccessResponseSchema, access);
  });

  apiRoute(router, "putAgentMemoryAccess", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    // The body is read once the caller may save it.
    const access = await mapped(() =>
      service.putAgentMemoryAccess(
        context.get("caller"),
        params.id,
        async () =>
          (await parseJsonBody(context, putAgentMemoryAccessRequestSchema))
            .memory_access,
      ),
    );
    return jsonWithSchema(context, agentMemoryAccessResponseSchema, access);
  });

  apiRoute(router, "getMemoryCeiling", async (context) => {
    const workspaceId = requireParams(
      context,
      workspaceParamsSchema,
    ).id.toLowerCase();
    const ceiling = await mapped(() =>
      service.getMemoryCeiling(context.get("caller"), workspaceId),
    );
    return jsonWithSchema(context, memoryCeilingSchema, ceiling);
  });

  apiRoute(router, "putMemoryCeiling", async (context) => {
    const workspaceId = requireParams(
      context,
      workspaceParamsSchema,
    ).id.toLowerCase();
    const ceiling = await mapped(() =>
      service.putMemoryCeiling(
        context.get("caller"),
        workspaceId,
        async () =>
          (await parseJsonBody(context, memoryCeilingSchema)).access_ceiling,
      ),
    );
    return jsonWithSchema(context, memoryCeilingSchema, ceiling);
  });
}
