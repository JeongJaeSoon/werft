import {
  agentIdParamsSchema,
  createRoutineRequestSchema,
  deleteRoutineResponseSchema,
  editRoutineRequestSchema,
  getRoutineQuerySchema,
  listRoutinesResponseSchema,
  pauseRoutineResponseSchema,
  previewRoutineRequestSchema,
  resumeRoutineRequestSchema,
  resumeRoutineResponseSchema,
  routineCountsSchema,
  routineDetailSchema,
  routineIdParamsSchema,
  routineReceiptResponseSchema,
  runRoutineResponseSchema,
  saveRoutineInstructionsRequestSchema,
  setRoutineChannelsRequestSchema,
  setRoutineChannelsResponseSchema,
} from "@werft-ai/contracts";
import type { RoutineService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  requireIdempotencyKey,
  requireParams,
  requireQuery,
} from "../errors.ts";

export function registerRoutineRoutes(
  router: ApiRouter,
  service: RoutineService,
) {
  apiRoute(router, "listAgentRoutines", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const listed = await service.list(context.get("caller"), params.id);
    return jsonWithSchema(context, listRoutinesResponseSchema, listed);
  });

  apiRoute(router, "previewAgentRoutine", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, previewRoutineRequestSchema);
    const counts = await service.preview(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, routineCountsSchema, counts);
  });

  apiRoute(router, "createAgentRoutine", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const key = requireIdempotencyKey(context);
    const body = await parseJsonBody(context, createRoutineRequestSchema);
    const made = await service.create(context.get("caller"), params.id, {
      idempotencyKey: key,
      body,
    });
    return jsonWithSchema(
      context,
      routineReceiptResponseSchema,
      made.response,
      made.created ? 201 : 200,
    );
  });

  apiRoute(router, "getRoutine", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    const query = requireQuery(context, getRoutineQuerySchema);
    const detail = await service.get(context.get("caller"), params.id, query);
    return jsonWithSchema(context, routineDetailSchema, detail);
  });

  apiRoute(router, "pauseRoutine", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    const paused = await service.pause(context.get("caller"), params.id);
    return jsonWithSchema(context, pauseRoutineResponseSchema, paused);
  });

  apiRoute(router, "resumeRoutine", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    // A console from before a place could be named sends no body.
    const body =
      (await context.req.arrayBuffer()).byteLength === 0
        ? {}
        : await parseJsonBody(context, resumeRoutineRequestSchema);
    const resumed = await service.resume(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, resumeRoutineResponseSchema, resumed);
  });

  apiRoute(router, "setRoutineChannels", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    const body = await parseJsonBody(context, setRoutineChannelsRequestSchema);
    const set = await service.setChannels(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, setRoutineChannelsResponseSchema, set);
  });

  apiRoute(router, "saveRoutineInstructions", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    const body = await parseJsonBody(
      context,
      saveRoutineInstructionsRequestSchema,
    );
    const saved = await service.saveInstructions(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, routineReceiptResponseSchema, saved);
  });

  apiRoute(router, "editRoutine", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    const body = await parseJsonBody(context, editRoutineRequestSchema);
    const edited = await service.edit(context.get("caller"), params.id, body);
    return jsonWithSchema(context, routineReceiptResponseSchema, edited);
  });

  apiRoute(router, "runRoutine", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    const opened = await service.runNow(context.get("caller"), params.id);
    return jsonWithSchema(context, runRoutineResponseSchema, opened, 201);
  });

  apiRoute(router, "deleteRoutine", async (context) => {
    const params = requireParams(context, routineIdParamsSchema);
    const deleted = await service.remove(context.get("caller"), params.id);
    return jsonWithSchema(context, deleteRoutineResponseSchema, deleted);
  });
}
