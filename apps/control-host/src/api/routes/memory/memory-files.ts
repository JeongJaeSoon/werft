import {
  agentIdParamsSchema,
  deleteMemoryFileLinesRequestSchema,
  deleteMemoryFileLinesResponseSchema,
  deleteMemoryFilesRequestSchema,
  deleteMemoryFilesResponseSchema,
  editMemoryFileRequestSchema,
  editMemoryFileResponseSchema,
  listConversationMemoryQuerySchema,
  listConversationMemoryResponseSchema,
  listMemoryFilesQuerySchema,
  listMemoryFilesResponseSchema,
  listMemoryUnplacedFilesResponseSchema,
  type MemoryDocumentId,
  memoryFileChangeResponseSchema,
  memoryFileParamsSchema,
  memoryFileResponseSchema,
  memoryHeldRevisionParamsSchema,
  memoryUnplacedFileResponseSchema,
  moveMemoryFilesBackRequestSchema,
  moveMemoryFilesBackResponseSchema,
  moveMemoryFilesRequestSchema,
  moveMemoryFilesResponseSchema,
  previewMemoryFilesRequestSchema,
  previewMemoryFilesResponseSchema,
  revertMemoryFileRequestSchema,
} from "@werft-ai/contracts";
import type { MemoryFileService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

/** Every body is read once the caller may see the agent. */
export function registerMemoryFileRoutes(
  router: ApiRouter,
  service: MemoryFileService,
) {
  apiRoute(router, "listMemoryFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listMemoryFilesQuerySchema);
    return jsonWithSchema(
      context,
      listMemoryFilesResponseSchema,
      await service.listMemoryFiles(context.get("caller"), id, query),
    );
  });

  apiRoute(router, "listConversationMemory", async (context) => {
    const { conversation } = requireQuery(
      context,
      listConversationMemoryQuerySchema,
    );
    return jsonWithSchema(
      context,
      listConversationMemoryResponseSchema,
      await service.listConversationMemory(context.get("caller"), conversation),
    );
  });

  apiRoute(router, "getMemoryFile", async (context) => {
    const params = requireParams(context, memoryFileParamsSchema);
    return jsonWithSchema(
      context,
      memoryFileResponseSchema,
      await service.getMemoryFile(
        context.get("caller"),
        params.id,
        params.document_id,
      ),
    );
  });

  apiRoute(router, "editMemoryFile", async (context) => {
    const params = requireParams(context, memoryFileParamsSchema);
    return jsonWithSchema(
      context,
      editMemoryFileResponseSchema,
      await service.editMemoryFile(
        context.get("caller"),
        params.id,
        params.document_id,
        () => parseJsonBody(context, editMemoryFileRequestSchema),
      ),
    );
  });

  apiRoute(router, "getMemoryFileChange", async (context) => {
    const params = requireParams(context, memoryHeldRevisionParamsSchema);
    return jsonWithSchema(
      context,
      memoryFileChangeResponseSchema,
      await service.getMemoryFileChange(
        context.get("caller"),
        params.id,
        params.document_id as MemoryDocumentId,
        params.revision,
      ),
    );
  });

  apiRoute(router, "revertMemoryFile", async (context) => {
    const params = requireParams(context, memoryHeldRevisionParamsSchema);
    return jsonWithSchema(
      context,
      editMemoryFileResponseSchema,
      await service.revertMemoryFile(
        context.get("caller"),
        params.id,
        params.document_id as MemoryDocumentId,
        params.revision,
        () => parseJsonBody(context, revertMemoryFileRequestSchema),
      ),
    );
  });

  apiRoute(router, "deleteMemoryFileLines", async (context) => {
    const params = requireParams(context, memoryFileParamsSchema);
    return jsonWithSchema(
      context,
      deleteMemoryFileLinesResponseSchema,
      await service.deleteMemoryFileLines(
        context.get("caller"),
        params.id,
        params.document_id,
        () => parseJsonBody(context, deleteMemoryFileLinesRequestSchema),
      ),
    );
  });

  apiRoute(router, "listMemoryUnplacedFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      listMemoryUnplacedFilesResponseSchema,
      await service.listMemoryUnplacedFiles(context.get("caller"), id),
    );
  });

  apiRoute(router, "getMemoryUnplacedFile", async (context) => {
    const params = requireParams(context, memoryFileParamsSchema);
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

  apiRoute(router, "previewMemoryFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      previewMemoryFilesResponseSchema,
      await service.previewMemoryFiles(context.get("caller"), id, () =>
        parseJsonBody(context, previewMemoryFilesRequestSchema),
      ),
    );
  });

  apiRoute(router, "moveMemoryFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      moveMemoryFilesResponseSchema,
      await service.moveMemoryFiles(context.get("caller"), id, () =>
        parseJsonBody(context, moveMemoryFilesRequestSchema),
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

  apiRoute(router, "deleteMemoryFiles", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      deleteMemoryFilesResponseSchema,
      await service.deleteMemoryFiles(context.get("caller"), id, () =>
        parseJsonBody(context, deleteMemoryFilesRequestSchema),
      ),
    );
  });
}
