import {
  slackEventEnvelopeSchema,
  slackEventsParamsSchema,
  slackEventsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SLACK_APP } from "../shared.ts";

export const slackEventsApi = defineApi({
  receiveSlackEvent: {
    method: "post",
    path: "/v1/slack/events/{agent_id}",
    params: slackEventsParamsSchema,
    parameters: { agent_id: "The agent whose Slack app sends the events." },
    tag: "Slack callbacks",
    summary: "Slack's Events API request URL for one agent's app",
    description:
      "Called by Slack, not by people: each agent app's event subscription points here (Finalize registers it when an https events address is known: `CONSOLE_ORIGIN`, or the address saved with PUT /v1/slack-settings when events enter apart from the console). The body is read up to 256 KiB (413 above that), then checked in this order: the `v0` signature (`X-Slack-Signature`) over the raw bytes with the app's signing secret, the `X-Slack-Request-Timestamp` within 300 seconds, then the JSON. An unknown agent, an agent without a created app, an app without a signing secret, a wrong, missing or stale signature all answer the same 401. A signed `url_verification` answers its `challenge`. An `event_callback` is stored once per `(team_id, event_id)`, so Slack's retries (`X-Slack-Retry-Num`) answer 200 without a second row; one for another app or team than the agent's install, from a bot, or of a message subtype other than `thread_broadcast`, is stored as dropped with its reason. `app_uninstalled` and `tokens_revoked` mark the install revoked and revoke the agent's identity on it, so the console shows the app as needing a reinstall; a repeat or an event sent before a reinstall changes nothing. `user_change` and `team_join` are not stored: only the person's kind (a member, a guest, or of another organization) is taken for the agent's install where the event arrives, and nothing else of the profile is kept or logged; one without its user object answers 400. Any other envelope type answers 200 and is ignored. A failed write answers 5xx so Slack sends the event again, and so does a signed event not stored within 2.5 seconds (503), inside Slack's 3-second limit; a write that lands after that answer is the one the retry finds. Counted only once the signature holds, so a request that fails it takes no room: per agent (installation config `slack_events_agent_per_minute`), other bots' posts to an agent apart from people's (`slack_events_bot_per_minute`), and overall (`slack_events_global_per_minute`), each per api process and minute; past one, 429 with `Retry-After`. A signed `user_change` or `team_join` is counted in none of these three: Slack sends one per profile change of anyone in the team and bounds them itself per app and team. Reads of the signing secret of an agent this process has not found before, as for an unknown agent id, are bounded at 1,000 a minute per process (429); a known agent's secret is read again past its cache time without counting. While the installation config cannot be read, 503.",
    auth: "public",
    body: slackEventEnvelopeSchema,
    requestExample: {
      token: "legacy-verification-token",
      team_id: "T0A1B2C3D",
      api_app_id: EXAMPLE_SLACK_APP.app_id,
      event: {
        type: "app_mention",
        user: "U0PERSON1",
        text: "<@U0B1C2D3E> summarize this thread",
        channel: "C0CHANNEL1",
        ts: "1761300000.000100",
      },
      type: "event_callback",
      event_id: "Ev0A1B2C3D4E",
      event_time: 1761300000,
    },
    success: {
      status: 200,
      schema: slackEventsResponseSchema,
      description:
        '`{"challenge": ...}` for a url_verification, `{"ok": true}` for everything else that was signed.',
      example: { ok: true },
    },
    errors: [400, 401, 413, 429, 503],
    idempotent: false,
  },
});
