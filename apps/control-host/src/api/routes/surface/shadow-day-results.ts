import { shadowDayResultsSchema } from "@werft-ai/contracts";
import type { ShadowDayResultService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";

export function registerShadowDayResultRoutes(
  router: ApiRouter,
  service: ShadowDayResultService,
) {
  apiRoute(router, "listShadowDayResults", async (context) => {
    const results = await service.list(context.get("caller"));
    return jsonWithSchema(context, shadowDayResultsSchema, results);
  });
}
