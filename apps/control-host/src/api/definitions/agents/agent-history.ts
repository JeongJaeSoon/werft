import {
  agentIdParamsSchema,
  listAgentSettingsHistoryResponseSchema,
  listAgentVersionsResponseSchema,
  paginationQuerySchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

const PAGE =
  "newest first, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. Read by whoever reads `GET /v1/agents/{id}`; API keys are refused. It changes nothing.";

export const agentHistoryApi = defineApi({
  listAgentVersions: {
    method: "get",
    path: "/v1/agents/{id}/versions",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's card versions, newest first",
    description: `Every card version saved for the agent, ${PAGE} \`GET /v1/agents/{id}\` answers the newest page itself, with \`versions_next_cursor\` to go on from here.`,
    auth: "session",
    query: paginationQuerySchema,
    success: {
      status: 200,
      schema: listAgentVersionsResponseSchema,
      description: "A page of the agent's card versions.",
    },
    errors: [400, 401, 403, 404, 503],
  },
  listAgentSettingsHistory: {
    method: "get",
    path: "/v1/agents/{id}/settings-history",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The settings saved for the agent, newest first",
    description: `The settings saved for the agent, ${PAGE} \`GET /v1/agents/{id}\` answers the newest page itself, with \`settings_history_next_cursor\` to go on from here. \`versions\` holds the card versions the page's settings are on and \`people\` names those who made them. Stored settings this build cannot read are left out of \`items\` and named in \`unreadable_settings\`, as in \`GET /v1/agents/{id}\`, so a page may hold fewer than \`limit\`.`,
    auth: "session",
    query: paginationQuerySchema,
    success: {
      status: 200,
      schema: listAgentSettingsHistoryResponseSchema,
      description: "A page of the agent's saved settings.",
    },
    errors: [400, 401, 403, 404, 503],
  },
});
