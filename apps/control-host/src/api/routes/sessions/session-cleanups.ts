import {
  listSessionCleanupsQuerySchema,
  listSessionCleanupsResponseSchema,
  restoreSessionCleanupParamsSchema,
  restoreSessionCleanupResponseSchema,
} from "@werft-ai/contracts";
import type { SessionCleanupAdminService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerSessionCleanupRoutes(
  router: ApiRouter,
  cleanups: SessionCleanupAdminService,
) {
  apiRoute(router, "listSessionCleanups", async (context) => {
    const query = requireQuery(context, listSessionCleanupsQuerySchema);
    const page = await mapped(() =>
      cleanups.list(context.get("caller"), query),
    );
    return jsonWithSchema(context, listSessionCleanupsResponseSchema, page);
  });

  apiRoute(router, "restoreSessionCleanup", async (context) => {
    const params = requireParams(context, restoreSessionCleanupParamsSchema);
    const restored = await mapped(() =>
      cleanups.restore(context.get("caller"), params.session_id),
    );
    return jsonWithSchema(
      context,
      restoreSessionCleanupResponseSchema,
      restored,
    );
  });
}
