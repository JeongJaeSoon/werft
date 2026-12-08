import {
  listSessionEgressDenialsQuerySchema,
  listSessionEgressDenialsResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { EgressDenialReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerSessionEgressDenialRoutes(
  router: ApiRouter,
  service: Pick<EgressDenialReadService, "listSessionEgressDenials">,
) {
  apiRoute(router, "listSessionEgressDenials", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const query = requireQuery(context, listSessionEgressDenialsQuerySchema);
    const page = await mapped(() =>
      service.listSessionEgressDenials(
        context.get("caller"),
        params.id.toLowerCase(),
        query,
      ),
    );
    return jsonWithSchema(
      context,
      listSessionEgressDenialsResponseSchema,
      page,
    );
  });
}
