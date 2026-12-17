import {
  agentBudgetLimitResponseSchema,
  agentIdParamsSchema,
  listAgentBudgetsQuerySchema,
  listAgentBudgetsResponseSchema,
  putAgentBudgetLimitRequestSchema,
  putAgentBudgetLimitResponseSchema,
} from "@werft-ai/contracts";
import type { AgentBudgetService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerAgentBudgetRoutes(
  router: ApiRouter,
  service: AgentBudgetService,
) {
  apiRoute(router, "getAgentBudgetLimit", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const read = await service.getAgentBudgetLimit(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentBudgetLimitResponseSchema, read);
  });

  apiRoute(router, "listAgentBudgets", async (context) => {
    const query = requireQuery(context, listAgentBudgetsQuerySchema);
    const listed = await service.listAgentBudgets(context.get("caller"), query);
    return jsonWithSchema(context, listAgentBudgetsResponseSchema, listed);
  });

  apiRoute(router, "putAgentBudgetLimit", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, putAgentBudgetLimitRequestSchema);
    const saved = await service.putAgentBudgetLimit(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, putAgentBudgetLimitResponseSchema, saved);
  });
}
