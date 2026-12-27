import {
  agentIdParamsSchema,
  deleteMemoryUnplacedFilesRequestSchema,
  deleteMemoryUnplacedFilesResponseSchema,
  listMemoryUnplacedFilesResponseSchema,
  memoryUnplacedFileParamsSchema,
  memoryUnplacedFileResponseSchema,
  moveMemoryFilesBackRequestSchema,
  moveMemoryFilesBackResponseSchema,
  moveMemoryUnplacedFilesRequestSchema,
  moveMemoryUnplacedFilesResponseSchema,
  previewMemoryUnplacedFilesRequestSchema,
  previewMemoryUnplacedFilesResponseSchema,
} from "@werft-ai/contracts";
import type { MemoryUnplacedService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

/** Every body is read once the caller may manage the agent. */
export function registerMemoryUnplacedRoutes(
  router: ApiRouter,
  service: MemoryUnplacedService,
) {
  apiRoute(router, "listMemoryUnplacedFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      listMemoryUnplacedFilesResponseSchema,
      await service.listMemoryUnplacedFiles(context.get("caller"), id),
    );
  });

  apiRoute(router, "getMemoryUnplacedFile", async (context) => {
    const params = requireParams(context, memoryUnplacedFileParamsSchema);
    return jsonWithSchema(
      context,
      memoryUnplacedFileResponseSchema,
      await service.getMemoryUnplacedFile(
        context.get("caller"),
        params.id,
        params.document_id,
      ),
    );
  });

  apiRoute(router, "previewMemoryUnplacedFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      previewMemoryUnplacedFilesResponseSchema,
      await service.previewMemoryUnplacedFiles(context.get("caller"), id, () =>
        parseJsonBody(context, previewMemoryUnplacedFilesRequestSchema),
      ),
    );
  });

  apiRoute(router, "moveMemoryUnplacedFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      moveMemoryUnplacedFilesResponseSchema,
      await service.moveMemoryUnplacedFiles(context.get("caller"), id, () =>
        parseJsonBody(context, moveMemoryUnplacedFilesRequestSchema),
      ),
    );
  });

  apiRoute(router, "moveMemoryFilesBack", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      moveMemoryFilesBackResponseSchema,
      await service.moveMemoryFilesBack(context.get("caller"), id, () =>
        parseJsonBody(context, moveMemoryFilesBackRequestSchema),
      ),
    );
  });

  apiRoute(router, "deleteMemoryUnplacedFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      deleteMemoryUnplacedFilesResponseSchema,
      await service.deleteMemoryUnplacedFiles(context.get("caller"), id, () =>
        parseJsonBody(context, deleteMemoryUnplacedFilesRequestSchema),
      ),
    );
  });
}
