import {
  agentIdParamsSchema,
  agentMemoryAccessResponseSchema,
  memoryCeilingSchema,
  putAgentMemoryAccessRequestSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const memoryAccessApi = defineApi({
  getAgentMemoryAccess: {
    method: "get",
    path: "/v1/agents/{id}/memory-access",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's memory setting and the workspace's ceiling",
    description:
      "`memory_access` is the agent's own setting (`off`, `read_only` or `read_write`, which a new agent starts with unless it was made with another; one made by an earlier release keeps what it had), `workspace_ceiling` the workspace's ceiling over every agent's (`read_write` by default). A turn gets no more than the lower of the two, and each turn is then judged by where it is asked. The setting may sit above the ceiling when the ceiling was lowered after it was saved: it is left as it was, and comes back into force when the ceiling is raised again. Owners and the agent's managers, signed in; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: agentMemoryAccessResponseSchema,
      description: "The setting and the ceiling.",
      example: { memory_access: "read_write", workspace_ceiling: "read_write" },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentMemoryAccess: {
    method: "put",
    path: "/v1/agents/{id}/memory-access",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn the agent's memory off, to read only, or to read and write",
    description:
      "Saves the agent's own memory setting on the agent; it makes no new settings version. A value above the workspace's ceiling is 400 `MEMORY_ACCESS_ABOVE_CEILING`, the value already stored included; `off` is always taken. Turning memory off keeps the folder's files: a session started afterwards does not mount it. A change writes a `set_agent_memory_access` receipt with `memory_access_before` and `memory_access_after` in its result; saving the value already stored writes none. Owners and the agent's managers, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: putAgentMemoryAccessRequestSchema,
    requestExample: { memory_access: "read_write" },
    success: {
      status: 200,
      schema: agentMemoryAccessResponseSchema,
      description: "Saved; the setting and the ceiling as they are now.",
      example: { memory_access: "read_write", workspace_ceiling: "read_write" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    errorCodes: { 400: ["BAD_REQUEST", "MEMORY_ACCESS_ABOVE_CEILING"] },
    idempotent: false,
  },
  getMemoryCeiling: {
    method: "get",
    path: "/v1/workspaces/{id}/memory-ceiling",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "The workspace's ceiling on its agents' memory",
    description:
      "`read_write` until an owner lowers it. Members of the workspace, signed in; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: memoryCeilingSchema,
      description: "The ceiling.",
      example: { access_ceiling: "read_write" },
    },
    errors: [401, 403, 404, 503],
  },
  putMemoryCeiling: {
    method: "put",
    path: "/v1/workspaces/{id}/memory-ceiling",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Set the ceiling on every agent's memory (owner)",
    description:
      "Caps every agent's memory setting: an agent's turns get no more than the lower of its setting and this, from the next turn handed out, and a harvest reads both again. Lowering it leaves each agent's setting as it was, so raising it again gives those settings back; an agent setting above the ceiling cannot be saved meanwhile. A change writes a `set_memory_ceiling` receipt with `access_ceiling_before` (`read_write` when none had been stored) and `access_ceiling_after` in its result; saving the value already stored writes none. Workspace owners, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: memoryCeilingSchema,
    requestExample: { access_ceiling: "read_only" },
    success: {
      status: 200,
      schema: memoryCeilingSchema,
      description: "Saved; the ceiling as it is now.",
      example: { access_ceiling: "read_only" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
