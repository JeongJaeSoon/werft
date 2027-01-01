import {
  agentIdentityParamsSchema,
  agentIdParamsSchema,
  linkAgentIdentityRequestSchema,
  linkAgentIdentityResponseSchema,
  listAgentIdentitiesResponseSchema,
  revokeAgentIdentityResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const agentIdentitiesApi = defineApi({
  linkAgentIdentity: {
    method: "post",
    path: "/v1/agents/{id}/identities",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Pin the agent to its Slack app's install in one team",
    description:
      "Slack events from that app and team then resolve to this agent and no other; events from another app, or after the identity or the install is revoked, are dropped. The install must be verified for the workspace (409 SLACK_NOT_INSTALLED); one already pinned to another agent answers 409 AGENT_IDENTITY_TAKEN, and to this agent 409 ALREADY_EXISTS. `credential_ref` names the bot token in the secret store, never its value, and is this identity's alone: a name another identity holds answers 409 CREDENTIAL_REF_IN_USE, and the name is freed when the identity is revoked. A name an earlier release connected to an agent is released from that agent, with an `unbind_credential` receipt. Owners and the agent's managers; API keys are refused. Writes a `link_agent_identity` receipt.",
    auth: "session",
    body: linkAgentIdentityRequestSchema,
    success: { status: 201, schema: linkAgentIdentityResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_NOT_INSTALLED",
        "AGENT_IDENTITY_TAKEN",
        "ALREADY_EXISTS",
        "CREDENTIAL_REF_IN_USE",
      ],
    },
    idempotent: false,
  },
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
