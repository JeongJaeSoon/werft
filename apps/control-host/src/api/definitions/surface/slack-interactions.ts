import {
  slackInteractionFormSchema,
  slackInteractionResponseSchema,
  slackInteractionsParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SLACK_APP } from "../shared.ts";

export const slackInteractionsApi = defineApi({
  receiveSlackInteraction: {
    method: "post",
    path: "/v1/slack/interactions/{agent_id}",
    params: slackInteractionsParamsSchema,
    parameters: {
      agent_id: "The agent whose Slack app sends the interactions.",
    },
    tag: "Slack callbacks",
    summary: "Slack's interactivity request URL for one agent's app",
    description:
      'Called by Slack, not by people: each agent app\'s interactivity points here, beside its events route (Finalize registers both when an https events address is known, as for the events route). It takes the buttons and the modal of the messages the agent posts in a thread when its session waits on a person: allow or deny a tool permission, answer a question. The form body is read up to 256 KiB (413 above that) and checked as events are: the `v0` signature over the raw bytes with the app\'s signing secret and the timestamp within 300 seconds, else the same 401. The `payload` field is Slack\'s JSON. Each press is judged for the Slack user who pressed it, through their linked account, as the same `session.approve` decision the web makes; a refusal, or a request already answered, is told to that person alone and nothing is answered twice. A request settled here updates its message in place with who settled it and how. A `block_actions` press answers `{"ok": true}`; a submitted question modal answers `{"response_action": "clear"}`, or `errors` naming the blocks to fix. Rate limited per agent and overall before any database read (429).',
    auth: "public",
    body: slackInteractionFormSchema,
    form: true,
    requestExample: {
      payload: JSON.stringify({
        type: "block_actions",
        api_app_id: EXAMPLE_SLACK_APP.app_id,
        team: { id: "T0A1B2C3D" },
        user: { id: "U0PERSON1" },
        channel: { id: "C0CHANNEL1" },
        message: { ts: "1761300000.000200", thread_ts: "1761300000.000100" },
        trigger_id: "1761300000.1234.abcdef",
        actions: [
          {
            action_id: "permission.allow",
            value: JSON.stringify({
              s: "019a0000-0000-7000-8000-0000000000d1",
              r: "toolu_01",
            }),
          },
        ],
      }),
    },
    success: {
      status: 200,
      schema: slackInteractionResponseSchema,
      description:
        '`{"ok": true}` for a button press, `{"response_action": "clear"}` or `{"response_action": "errors", ...}` for a submitted modal.',
      example: { ok: true },
    },
    errors: [400, 401, 413, 429, 503],
    idempotent: false,
  },
});
