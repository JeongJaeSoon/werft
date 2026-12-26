import {
  listSessionHandoffsResponseSchema,
  parseSessionId,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { createSessionHandoffService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

export function registerSessionHandoffRoutes(
  router: ApiRouter,
  deps: Parameters<typeof createSessionHandoffService>[0],
) {
  const service = createSessionHandoffService(deps);
  apiRoute(router, "listSessionHandoffs", async (context) => {
    const { id } = requireParams(context, sessionIdParamsSchema);
    const listed = await mapped(() =>
      service.listHandoffs(context.get("caller"), parseSessionId(id)),
    );
    return jsonWithSchema(context, listSessionHandoffsResponseSchema, listed);
  });
}
