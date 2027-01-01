import {
  createPersonRoutineRequestSchema,
  deletePersonRoutineResponseSchema,
  editPersonRoutineRequestSchema,
  listPersonRoutinesResponseSchema,
  personRoutineResponseSchema,
  routineIdParamsSchema,
  startPersonRoutineRequestSchema,
} from "@werft-ai/contracts";
import type { PersonRoutineService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireIdempotencyKey, requireParams } from "../errors.ts";

/** The caller's own routines with the assistant, and nobody else's. */
export function registerPersonRoutineRoutes(
  router: ApiRouter,
  service: PersonRoutineService,
) {
  apiRoute(router, "listMyRoutines", async (context) =>
    jsonWithSchema(
      context,
      listPersonRoutinesResponseSchema,
      await service.list(context.get("caller")),
    ),
  );

  apiRoute(router, "createMyRoutine", async (context) => {
    const idempotencyKey = requireIdempotencyKey(context);
    const body = await parseJsonBody(context, createPersonRoutineRequestSchema);
    return jsonWithSchema(
      context,
      personRoutineResponseSchema,
      await service.create(context.get("caller"), { idempotencyKey, body }),
    );
  });

  apiRoute(router, "editMyRoutine", async (context) => {
    const { id } = requireParams(context, routineIdParamsSchema);
    const body = await parseJsonBody(context, editPersonRoutineRequestSchema);
    return jsonWithSchema(
      context,
      personRoutineResponseSchema,
      await service.edit(context.get("caller"), id, body),
    );
  });

  apiRoute(router, "startMyRoutine", async (context) => {
    const { id } = requireParams(context, routineIdParamsSchema);
    const body = await parseJsonBody(context, startPersonRoutineRequestSchema);
    return jsonWithSchema(
      context,
      personRoutineResponseSchema,
      await service.start(context.get("caller"), id, body),
    );
  });

  apiRoute(router, "pauseMyRoutine", async (context) => {
    const { id } = requireParams(context, routineIdParamsSchema);
    return jsonWithSchema(
      context,
      personRoutineResponseSchema,
      await service.pause(context.get("caller"), id),
    );
  });

  apiRoute(router, "deleteMyRoutine", async (context) => {
    const { id } = requireParams(context, routineIdParamsSchema);
    return jsonWithSchema(
      context,
      deletePersonRoutineResponseSchema,
      await service.remove(context.get("caller"), id),
    );
  });
}
