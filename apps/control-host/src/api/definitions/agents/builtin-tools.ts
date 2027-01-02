import {
  agentBuiltinToolsSchema,
  agentIdParamsSchema,
  putBuiltinToolPermissionsRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { savedSince } from "../shared.ts";

export const builtinToolsApi = defineApi({
  getAgentBuiltinTools: {
    method: "get",
    path: "/v1/agents/{id}/builtin-tools",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read what the agent may do with the built-in tools",
    description:
      "`shell` is running commands (`Bash`), `file_edit` changing files (`Edit`, `Write`, `NotebookEdit`) and `web` the web (`WebFetch`, `WebSearch`). `allow` leaves each call to the permission mode, `ask` has a person allow each call, and `block` keeps the tools out of the agent's list. An agent starts with all three on `allow`. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: agentBuiltinToolsSchema,
      description: "The three values.",
      example: {
        permissions: { shell: "allow", file_edit: "allow", web: "ask" },
      },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentBuiltinTools: {
    method: "put",
    path: "/v1/agents/{id}/builtin-tools",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Allow, ask about or block the agent's built-in tools",
    description: `\`permissions\` gives the groups it names their value; the others stay. ${savedSince("expected_permissions")} It makes no new settings version and reaches every session of the agent from its next turn: a turn already running ends with the values it began with, but a model call carrying the web search tool is refused at once when \`web\` is \`block\`. \`ask\` asks in every permission mode, for each call on its own: an allow cannot be kept for the session, and a routine, which asks no one, does not run the call. Blocking \`file_edit\` leaves the shell, which can change files too, and the agent still writes its own memory files. The switches that turn web search off for the workspace or the agent stay: the stricter of the two holds. Writes a \`set_agent_builtin_tools\` receipt with what changed, before and after; saving what is stored writes none. Agent managers and owners with a web session only; API keys are refused, before the body is read.`,
    auth: "session",
    body: putBuiltinToolPermissionsRequestSchema,
    bodyAfterAccess: true,
    requestExample: {
      permissions: { web: "ask" },
      expected_permissions: { web: "allow" },
    },
    success: {
      status: 200,
      schema: agentBuiltinToolsSchema,
      description: "Saved; the three values as they are now.",
      example: {
        permissions: { shell: "allow", file_edit: "allow", web: "ask" },
      },
    },
    errors: [400, 401, 403, 404, 412, 413, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    idempotent: false,
  },
});
