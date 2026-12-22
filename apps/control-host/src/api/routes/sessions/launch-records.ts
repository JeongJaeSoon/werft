import {
  listLaunchRecordsQuerySchema,
  listLaunchRecordsResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { LaunchRecordReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerLaunchRecordRoutes(
  router: ApiRouter,
  service: LaunchRecordReadService,
) {
  apiRoute(router, "listSessionLaunchRecords", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const query = requireQuery(context, listLaunchRecordsQuerySchema);
    const page = await mapped(() =>
      service.listSessionLaunchRecords(
        context.get("caller"),
        params.id.toLowerCase(),
        query,
      ),
    );
    return jsonWithSchema(context, listLaunchRecordsResponseSchema, page);
  });
}
