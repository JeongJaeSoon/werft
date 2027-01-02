import {
  agentIdentityParamsSchema,
  agentIdParamsSchema,
  listAgentIdentitiesResponseSchema,
  revokeAgentIdentityResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const agentIdentitiesApi = defineApi({
  listAgentIdentities: {
    method: "get",
    path: "/v1/agents/{id}/identities",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's Slack app identities",
    description:
      "Active first, then revoked, newest first within each; up to 50. Owners, the agent's managers and the active people in its managing team and additional teams.",
    auth: "session",
    success: { status: 200, schema: listAgentIdentitiesResponseSchema },
    errors: [401, 403, 404, 503],
  },
  revokeAgentIdentity: {
    method: "delete",
    path: "/v1/agents/{id}/identities/{identity_id}",
    params: agentIdentityParamsSchema,
    parameters: { identity_id: "The agent identity's id." },
    tag: "Agents",
    summary: "Revoke an agent identity",
    description:
      "Events from that app and team are dropped from then on, including events already waiting to be processed. Revoking one already revoked changes nothing and answers a null `receipt_id`; otherwise writes a `revoke_agent_identity` receipt. The agent's Slack channel bindings in that install are revoked with it. Linking again makes a new identity.",
    auth: "session",
    success: { status: 200, schema: revokeAgentIdentityResponseSchema },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
