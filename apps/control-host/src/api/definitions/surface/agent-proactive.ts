import {
  agentIdParamsSchema,
  agentProactiveSchema,
  setAgentProactiveRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

const AGENT_PROACTIVE_EXAMPLE = {
  state: "listening",
  listening_until: "2026-12-22T05:10:00Z",
  can_manage: true,
  switches_mention_path: false,
  unavailable: null,
};

export const agentProactiveApi = defineApi({
  getAgentProactive: {
    method: "get",
    path: "/v1/agents/{id}/slack/proactive",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read whether the agent speaks first in channels",
    description:
      "Whether the agent judges messages no one addressed to it and proposes tasks in the channels it listens to. `state` is `off` (it hears mentions alone; answers to a mention go on), `waiting` (on, until the first channel a person invites it to), `listening` (on, through its first day, which ends at `listening_until`) or `on`. `can_manage` says whether the reader may change it (`binding.manage`: workspace owners and the agent's managers). `switches_mention_path` is true when turning it on also raises the agent's conversation switch to `on`, because a person set it to `off` or `shadow`. `unavailable` is `conversation_runtime_missing` when no conversation runtime has ever reported to this install, and turning it on is then refused. Read by whoever reads the agent's settings, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: agentProactiveSchema,
      description: "Where the agent's speaking first stands.",
      example: AGENT_PROACTIVE_EXAMPLE,
    },
    errors: [401, 403, 404, 503],
  },
  setAgentProactive: {
    method: "put",
    path: "/v1/agents/{id}/slack/proactive",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn the agent's speaking first on or off",
    description:
      "Turns the agent's speaking first on or off. It applies at once and makes no new settings version. Off stops only the proposals: the agent still answers a mention, a DM and what it was asked, and the messages it held for judgment are dropped. Turning it on puts the agent in `waiting` or `listening` while its first day is still to come or running, and in `on` otherwise; the agent's first day is not skipped. When a person had set the conversation switch to `off` or `shadow` (`switches_mention_path`), turning it on raises the switch to `on` in the same transaction, as `POST /v1/agents/{id}/slack/conversation/rollout` would from `shadow`, and each open thread keeps the report mode it had; that is refused 409 with `details.reason_code` `conversation_runtime_missing`, and nothing changes, while no conversation runtime has ever reported. Asking for what already shows changes nothing and writes no receipt. A change writes one `set_agent_proactive` receipt (`{agent_id, before, after, by, buffered_dropped}`, `before` and `after` being the states above), and a raised switch its own `set_conversation_rollout` receipt. Answers as GET does. Workspace owners and the agent's managers (`binding.manage`), with a web session only.",
    auth: "session",
    body: setAgentProactiveRequestSchema,
    requestExample: { enabled: false },
    success: {
      status: 200,
      schema: agentProactiveSchema,
      description: "The agent's speaking first after this change.",
      example: {
        ...AGENT_PROACTIVE_EXAMPLE,
        state: "off",
        listening_until: null,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
});
