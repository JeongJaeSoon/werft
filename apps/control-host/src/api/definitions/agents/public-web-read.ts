import {
  agentIdParamsSchema,
  agentPublicWebReadSchema,
  publicWebReadRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const publicWebReadApi = defineApi({
  getAgentPublicWebRead: {
    method: "get",
    path: "/v1/agents/{id}/public-web-read",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read whether the agent may read unlisted public addresses",
    description:
      "`public_web_read` is the agent's own switch; `workspace_public_web_read` is its workspace's. The agent's sessions have public web read when either is on. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: agentPublicWebReadSchema,
      description: "The agent's switch and its workspace's.",
      example: { public_web_read: false, workspace_public_web_read: false },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentPublicWebRead: {
    method: "put",
    path: "/v1/agents/{id}/public-web-read",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn public web read on or off for one agent (owner)",
    description:
      "Saves the agent's own switch; it makes no new settings version. While on, the egress proxy opens a public address that no allowed address lists to the agent's sessions, for GET, HEAD and OPTIONS requests only, as the workspace's switch does (POST /v1/workspaces/{id}/public-web-read). Turning it off changes nothing while the workspace's switch is on. A change writes a `set_agent_public_web_read` receipt with `public_web_read_before` and `public_web_read_after`; saving the value already stored writes none. Owners of the workspace, signed in; the agent's managers, members and API keys are 403, refused before the body is read.",
    auth: "session",
    body: publicWebReadRequestSchema,
    requestExample: { public_web_read: true },
    success: {
      status: 200,
      schema: agentPublicWebReadSchema,
      description: "Saved; the setting as it is now.",
      example: { public_web_read: true, workspace_public_web_read: false },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
