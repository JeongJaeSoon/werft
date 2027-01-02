import {
  agentIdParamsSchema,
  listAgentSettingsHistoryResponseSchema,
  listAgentVersionsResponseSchema,
  paginationQuerySchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID, EXAMPLE_USER_ID } from "../shared.ts";

const EXAMPLE_VERSION = {
  id: "5e0b7d3c-1f4a-4c8e-9a26-7d3f1b5c8e90",
  agent_id: EXAMPLE_AGENT_ID,
  version_no: 42,
  card: {
    agents_md: "Answer in short sentences.",
    model: "claude-sonnet-5",
    capabilities: { mcp: null },
  },
  content_sha256: "2d9f".repeat(16),
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-10-11T08:00:00.000Z",
};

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
      example: { items: [EXAMPLE_VERSION], next_cursor: "NDE" },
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
      example: {
        items: [
          {
            id: `sha256:${"5b".repeat(32)}`,
            agent_id: EXAMPLE_AGENT_ID,
            version_id: EXAMPLE_VERSION.id,
            card_sha256: EXAMPLE_VERSION.content_sha256,
            connection_id: "anthropic",
            repository_id: null,
            runtime_config_snapshot: { model: "claude-sonnet-5" },
            effective_tools: { tools: ["Read", "Grep"], mcp: [] },
            policy_pins: {},
            instructions_snapshot: null,
            instructions_length: null,
            created_by: EXAMPLE_USER_ID,
            created_at: "2026-10-11T08:00:00.000Z",
            approved_by: EXAMPLE_USER_ID,
            approved_at: "2026-10-11T08:00:00.000Z",
            label: "2026-10-11_08:00:00",
            activated_at: "2026-10-11T08:00:00.000Z",
            deactivated_at: null,
          },
        ],
        versions: [EXAMPLE_VERSION],
        unreadable_settings: [],
        people: [
          {
            user_id: EXAMPLE_USER_ID,
            display_name: "Kim",
            active: true,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
});
