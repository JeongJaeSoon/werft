import {
  agentIdParamsSchema,
  getSlackConversationResponseSchema,
  setConversationRolloutRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

const SLACK_CONVERSATION_EXAMPLE = {
  rollout: "off",
  can_approve: true,
};

export const slackConversationApi = defineApi({
  getSlackConversation: {
    method: "get",
    path: "/v1/agents/{id}/slack/conversation",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read the agent's conversation switch",
    description:
      "The agent's conversation switch (`rollout`: `off`, `shadow`, `on`) and whether the reader may change it (`can_approve`: a workspace owner). Owners, the agent's managers and the active people in its managing team and additional teams, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: getSlackConversationResponseSchema,
      description: "The agent's conversation switch.",
      example: SLACK_CONVERSATION_EXAMPLE,
    },
    errors: [401, 403, 404, 503],
  },
  setSlackConversationRollout: {
    method: "post",
    path: "/v1/agents/{id}/slack/conversation/rollout",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Change the agent's conversation switch",
    description:
      "Sets the agent's conversation switch to `off`, `shadow` or `on`, for an install whose response servers are gone: at `off` the agent opens a session to answer a call. While a response server is there, the server raises an agent at `off` or `shadow` to `on` by itself, with speaking first turned off, so a value set here does not stay. In `shadow` the agent holds for judgment the messages its work path does not take: in a channel it listens to every message of (`free`), unmentioned messages and replies in threads not tied to its work; in any channel it listens to, replies in a thread it took part in lately that no work holds. Each one judged before it expires gets a judgment record; nothing is posted to Slack for them. Once raised, it posts one line in each such `free` channel it may post in, once per notice version that asks channels to be told again; the post can fail. In `on` the agent answers: a mention, a DM or a message M1 chose to step into gets a conversation turn, and a thread that picks no report mode hears its work as one progress message. `on` is taken from `shadow` only: from `off` it is refused 400 BAD_REQUEST with `details.reason_code` `rollout_on_requires_shadow`, and nothing changes. Leaving `on` (to `shadow` or `off`) cancels the agent's Slack conversation turns no runtime has taken yet (they end as `rollout_lowered`, with no reply and no try again, and each Slack thread they were in (one with a thread ts) gets one line queued, in the agent's card language or else the product's, saying the agent is off; the line is sent after the change commits and its send can fail, and a thread with no Slack app to say it, or whose line cannot be queued, is counted in the receipt's `untold_threads` and leaves the change as it is); a turn already running and a task session go on to their end. A change into or out of `on` gives each open thread that took its report mode from the rollout (no mode of its own, and a DM or a channel that picks none) the mode it had: `per_step` going to `on`, `progress` leaving it. A change writes one `set_conversation_rollout` receipt in its transaction; setting the value it holds writes nothing. `off` removes every message the agent holds for judgment and stops new judgments; its judgment records and channel summaries stay. Answers the switch as GET does. Workspace owners only, not the agent's managers (403 with `details.reason_code` `owner_required`), with a web session only.",
    auth: "session",
    body: setConversationRolloutRequestSchema,
    requestExample: { rollout: "on" },
    success: {
      status: 200,
      schema: getSlackConversationResponseSchema,
      description: "The switch after this change.",
      example: { ...SLACK_CONVERSATION_EXAMPLE, rollout: "on" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
