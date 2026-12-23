import { listAgentBudgetAlertsResponseSchema } from "@werft-ai/contracts";
import type { AgentBudgetAlertService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";

export function registerAgentBudgetAlertRoutes(
  router: ApiRouter,
  service: AgentBudgetAlertService,
) {
  apiRoute(router, "listAgentBudgetAlerts", async (context) => {
    const read = await service.listAgentBudgetAlerts(context.get("caller"));
    return jsonWithSchema(context, listAgentBudgetAlertsResponseSchema, read);
  });
}
