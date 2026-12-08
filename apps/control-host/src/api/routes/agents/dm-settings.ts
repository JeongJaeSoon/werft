import {
  agentDmSettingsSchema,
  agentIdParamsSchema,
} from "@werft-ai/contracts";
import type { DmSettingsService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

export function registerDmSettingsRoutes(
  router: ApiRouter,
  service: DmSettingsService,
) {
  apiRoute(router, "putAgentDmSettings", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    // The body is read once the caller may save it.
    const saved = await mapped(() =>
      service.putAgentDmSettings(context.get("caller"), params.id, () =>
        parseJsonBody(context, agentDmSettingsSchema),
      ),
    );
    return jsonWithSchema(context, agentDmSettingsSchema, saved);
  });
}
