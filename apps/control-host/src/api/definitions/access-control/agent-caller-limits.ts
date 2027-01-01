import {
  agentCallerLimitsSchema,
  agentIdParamsSchema,
  putAgentCallerLimitsRequestSchema,
  putAgentCallerLimitsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_TEAM_ID } from "../shared.ts";

export const agentCallerLimitsApi = defineApi({
  getAgentCallerLimits: {
    method: "get",
    path: "/v1/agents/{id}/caller-limits",
    params: agentIdParamsSchema,
    screenPending: true,
    tag: "Agents",
    summary: "What callers may do through an agent",
    description:
      "One rule per caller target: the whole `workspace`, a `team` or a Slack `channel`. A rule's `tools_deny` names what the caller may not use; `repositories` and `mcp_servers` name all the caller may use, `null` meaning no limit and `[]` none. Owners and the agent's own managers read it, as they edit it; never an API key. `revision` is the `If-Match` of the next edit; it moves with every change, and with the archive of a team the agent has a rule for. Reading it changes no session: these are stored rules, not a decision.",
    auth: "session",
    success: {
      status: 200,
      schema: agentCallerLimitsSchema,
      description: "The agent's caller limit rules.",
      example: {
        rules: [
          {
            target: { kind: "team", id: EXAMPLE_TEAM_ID },
            tools_deny: ["shell"],
            repositories: ["platform"],
            mcp_servers: null,
          },
        ],
        revision: 2,
      },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentCallerLimits: {
    method: "put",
    path: "/v1/agents/{id}/caller-limits",
    params: agentIdParamsSchema,
    screenPending: true,
    tag: "Agents",
    summary: "Replace what callers may do through an agent",
    description:
      "Owners and the agent's own managers; never an API key. The whole set is replaced and `If-Match: <revision>` is required, so two edits cannot overwrite each other: the later one answers 412. A target is a `workspace`, a `team` or a Slack `channel`, once each; a person is not a target here (400). Tool and MCP server names are not checked. A repository id this edit adds to a target must be in the catalog (400, `details.reason_code` `repository_not_in_catalog`, `details.repository_ids`); an id the target already holds stays, whatever the catalog says now, and counts as no allowance. An owner names any live team; anyone else adds a rule only for a team they are in (403 FORBIDDEN, `details.reason_code` `team_not_allowed`), and removing a rule needs only this right. A team that is not in the workspace or is deleted is 404. Archiving a team deletes its rules and moves the `revision` of the agents that had one. A session already running has the limits of whoever started it fixed on it again at its next turn boundary, so a limit this edit lifts no longer holds a widened server or tool back from that turn. Writes a `set_agent_caller_limits` receipt with the rules before and after unless nothing changed (`receipt_id` null, `revision` kept).",
    auth: "session",
    body: putAgentCallerLimitsRequestSchema,
    requestExample: {
      rules: [
        {
          target: { kind: "team", id: EXAMPLE_TEAM_ID },
          tools_deny: ["shell"],
          repositories: ["platform"],
          mcp_servers: null,
        },
      ],
    },
    success: {
      status: 200,
      schema: putAgentCallerLimitsResponseSchema,
      description: "The rules now held, and their new `revision`.",
      example: {
        limits: {
          rules: [
            {
              target: { kind: "team", id: EXAMPLE_TEAM_ID },
              tools_deny: ["shell"],
              repositories: ["platform"],
              mcp_servers: null,
            },
          ],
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
