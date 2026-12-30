import {
  agentIdParamsSchema,
  agentRoutineDigestRequestSchema,
  agentRoutineDigestSchema,
} from "@werft-ai/contracts";
import type { AgentRoutineDigestService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentRoutineDigestRoutes(
  router: ApiRouter,
  service: AgentRoutineDigestService,
) {
  apiRoute(router, "getAgentRoutineDigest", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const digest = await service.getAgentRoutineDigest(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentRoutineDigestSchema, digest);
  });
  apiRoute(router, "putAgentRoutineDigest", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    // The body is read once the caller may save it.
    const saved = await service.putAgentRoutineDigest(
      context.get("caller"),
      params.id,
      () => parseJsonBody(context, agentRoutineDigestRequestSchema),
    );
    return jsonWithSchema(context, agentRoutineDigestSchema, saved);
  });
}
