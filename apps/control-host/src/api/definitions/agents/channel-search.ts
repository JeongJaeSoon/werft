import {
  agentChannelSearchRequestSchema,
  agentChannelSearchSchema,
  agentIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const channelSearchApi = defineApi({
  getAgentChannelSearch: {
    method: "get",
    path: "/v1/agents/{id}/channel-search",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read whether the agent may search public Slack channels",
    description:
      "`channel_search_off` is the agent's own switch; `workspace_channel_search` is its workspace's. The agent searches only while the workspace's is on and the agent's is not off, and only once its Slack app holds the bot scope `search:read.public`. An app is asked for that scope only while both switches let the agent search, so turning one on later may leave its app waiting for one more approval in Slack. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: agentChannelSearchSchema,
      description: "The agent's switch and its workspace's.",
      example: { channel_search_off: false, workspace_channel_search: true },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentChannelSearch: {
    method: "put",
    path: "/v1/agents/{id}/channel-search",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary:
      "Turn search of public Slack channels off or on for one agent (owner)",
    description:
      "Saves on the agent whether it is kept from searching public Slack channels while its workspace lets it; it saves no new settings and applies from the next search. While off, the agent reads only the channels it is in. Turned back on, the agent follows its workspace again; while the workspace has it off, turning one agent on is 400 `workspace_channel_search_off`. A change writes a `set_agent_channel_search` receipt with `channel_search_off_before` and `channel_search_off_after`; saving the value already stored writes none. Owners of the workspace, signed in; the agent's managers, members and API keys are 403, refused before the body is read.",
    auth: "session",
    body: agentChannelSearchRequestSchema,
    requestExample: { channel_search_off: true },
    success: {
      status: 200,
      schema: agentChannelSearchSchema,
      description: "Saved; the setting as it is now.",
      example: { channel_search_off: true, workspace_channel_search: true },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
