import {
  agentIdParamsSchema,
  agentWebSearchRequestSchema,
  agentWebSearchSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const webSearchApi = defineApi({
  getAgentWebSearch: {
    method: "get",
    path: "/v1/agents/{id}/web-search",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read whether the agent may use WebSearch",
    description:
      "`web_search_off` is the agent's own switch; `workspace_web_search` is its workspace's. The agent's sessions have WebSearch only while the workspace's is on and the agent's is not off. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: agentWebSearchSchema,
      description: "The agent's switch and its workspace's.",
      example: { web_search_off: false, workspace_web_search: true },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentWebSearch: {
    method: "put",
    path: "/v1/agents/{id}/web-search",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn WebSearch off or back on for one agent (owner)",
    description:
      "Saves on the agent whether its sessions are kept from WebSearch while their workspace has it on; it makes no new settings version. A session claimed from then on runs without the tool, and its model calls carrying the web search tool are refused at the egress proxy from the next call on. Turned back on, the agent follows its workspace again; while the workspace has WebSearch off this changes nothing. A change writes a `set_agent_web_search` receipt with `web_search_off_before` and `web_search_off_after`; saving the value already stored writes none. Owners of the workspace, signed in; the agent's managers, members and API keys are 403, refused before the body is read.",
    auth: "session",
    body: agentWebSearchRequestSchema,
    requestExample: { web_search_off: true },
    success: {
      status: 200,
      schema: agentWebSearchSchema,
      description: "Saved; the setting as it is now.",
      example: { web_search_off: true, workspace_web_search: true },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
