import {
  getAssistantResponseSchema,
  saveAssistantResponseSchema,
  turnOnAssistantRequestSchema,
  updateAssistantRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID } from "../shared.ts";

const ASSISTANT_SAVED_EXAMPLE = {
  assistant: {
    id: EXAMPLE_AGENT_ID,
    name: "Werft Assistant",
    character: { kind: "lifebuoy", color: "orange" },
    status: "active",
    emergency_stop: null,
    awaiting_budget: null,
    usable: true,
    ready: true,
    settings: {
      connection_id: "main",
      model: "claude-sonnet-5-6",
      failure: null,
    },
  },
  settings_save: {
    status: "unchanged",
    reason: null,
    settings_id: null,
    version_id: "5b1d7e3a-9c4f-4d28-8a60-1f3e5c7b9d02",
  },
};

export const assistantApi = defineApi({
  getAssistant: {
    method: "get",
    path: "/v1/assistant",
    tag: "Agents",
    summary: "Read the workspace's assistant",
    description:
      "`assistant` is null while the workspace has not turned it on. `usable` says whether the caller may use it, and `ready` is false while its first settings were refused. `settings` is the connection and model last saved, with the reason they were refused if they were; it is null for anyone but a workspace owner. Any member; API keys are refused. The assistant is in no list of agents, and `GET /v1/agents/{id}` answers 404 for it.",
    auth: "session",
    success: {
      status: 200,
      schema: getAssistantResponseSchema,
      description: "The assistant, or null.",
      example: { assistant: null },
    },
    errors: [401, 403, 503],
  },
  turnOnAssistant: {
    method: "post",
    path: "/v1/assistant",
    tag: "Agents",
    summary: "Turn on the workspace's one assistant (owner)",
    description:
      "Everyone `usage` names uses the same assistant, and each has their own conversation, memory and accounts with it. A workspace has one: while it is there a second request is 409 ALREADY_EXISTS, whoever sends it. Its name follows the primary owner's language, and nobody gives it another name, face or instructions. `model` must be one the connection offers (`GET /v1/connections`); when the settings are refused, `settings_save.status` is `failed` with the reason, the assistant is kept, and `PATCH /v1/assistant` saves again. Who uses it, its monthly budget, its emergency stop and its deletion are then the `/v1/agents/{id}` routes. A team in `usage` that is not in the workspace or is deleted is 404. Owners of the workspace; API keys are refused. Writes a `create_agent` receipt.",
    auth: "session",
    body: turnOnAssistantRequestSchema,
    requestExample: {
      connection_id: "main",
      model: "claude-sonnet-5-6",
      usage: { scope: "workspace", teams: [] },
      monthly_budget_usd: 100,
    },
    success: {
      status: 201,
      schema: saveAssistantResponseSchema,
      description: "The assistant, and what became of its settings.",
      example: ASSISTANT_SAVED_EXAMPLE,
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  updateAssistant: {
    method: "patch",
    path: "/v1/assistant",
    tag: "Agents",
    summary: "Change the assistant's model (owner)",
    description:
      "Saves the connection and model and puts them in use at once, as `PATCH /v1/agents/{id}` does. While the workspace has no assistant it is 404. Owners of the workspace; API keys are refused.",
    auth: "session",
    body: updateAssistantRequestSchema,
    requestExample: { connection_id: "main", model: "claude-sonnet-5-6" },
    success: {
      status: 200,
      schema: saveAssistantResponseSchema,
      description: "The assistant, and what became of the save.",
      example: ASSISTANT_SAVED_EXAMPLE,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
