import {
  agentIdParamsSchema,
  agentUsageSchema,
  putAgentUsageRequestSchema,
  putAgentUsageResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_TEAM_ID } from "../shared.ts";

export const agentUsageApi = defineApi({
  getAgentUsage: {
    method: "get",
    path: "/v1/agents/{id}/usage",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Who may use an agent",
    description:
      "`scope` is `workspace` (every member of the workspace) or `private` (the members of `teams`). Owners and the agent's own managers read it, as they edit it; never an API key. `revision` is the `If-Match` of the next edit; it moves with every change, and with the archive of a team the agent lists. Reading it changes no session: this is the setting, not a decision.",
    auth: "session",
    success: {
      status: 200,
      schema: agentUsageSchema,
      description: "The agent's usage setting.",
      example: {
        scope: "private",
        teams: [{ id: EXAMPLE_TEAM_ID, name: "Platform" }],
        revision: 2,
      },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentUsage: {
    method: "put",
    path: "/v1/agents/{id}/usage",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Replace who may use an agent",
    description:
      "Owners and the agent's own managers; never an API key. The whole setting is replaced and `If-Match: <revision>` is required, so two edits cannot overwrite each other: the later one answers 412. `private` names at least one team and `workspace` none (400). An owner names any live team; anyone else adds only a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`), and removing a team needs only this right. A team that is not in the workspace or is deleted is 404. Archiving a team removes it from every list and moves those agents' `revision`; an agent left `private` with no team admits no one but the people who manage it. Writes a `set_agent_usage` receipt with the setting before and after unless nothing changed (`receipt_id` null, `revision` kept).",
    auth: "session",
    body: putAgentUsageRequestSchema,
    requestExample: {
      scope: "private",
      teams: [{ id: EXAMPLE_TEAM_ID }],
    },
    success: {
      status: 200,
      schema: putAgentUsageResponseSchema,
      description: "The setting now held, and its new `revision`.",
      example: {
        usage: {
          scope: "private",
          teams: [{ id: EXAMPLE_TEAM_ID, name: "Platform" }],
          revision: 3,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 428, 503],
    errorCodes: {
      412: ["VERSION_MISMATCH"],
      428: ["PRECONDITION_REQUIRED"],
    },
    ifMatch: "revision",
    idempotent: false,
  },
});
