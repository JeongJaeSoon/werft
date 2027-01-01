import {
  agentIdentityParamsSchema,
  agentIdParamsSchema,
  listAgentIdentitiesResponseSchema,
  revokeAgentIdentityResponseSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { AgentIdentityService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentIdentityRoutes(
  router: ApiRouter,
  deps: { service: AgentIdentityService; logger?: StructuredLogger },
) {
  const { service, logger } = deps;

  apiRoute(router, "listAgentIdentities", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const page = await service.listAgentIdentities(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, listAgentIdentitiesResponseSchema, page);
  });

  apiRoute(router, "revokeAgentIdentity", async (context) => {
    const params = requireParams(context, agentIdentityParamsSchema);
    const revoked = await service.revokeAgentIdentity(
      context.get("caller"),
      params.id,
      params.identity_id,
    );
    if (revoked.receipt_id !== null) {
      logger?.info("Agent identity revoked", {
        agent_id: params.id,
        agent_identity_id: params.identity_id,
      });
    }
    return jsonWithSchema(context, revokeAgentIdentityResponseSchema, revoked);
  });
}
