import {
  agentIdParamsSchema,
  getSlackJudgmentsQuerySchema,
  getSlackJudgmentsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const slackJudgmentsApi = defineApi({
  getSlackJudgments: {
    method: "get",
    path: "/v1/agents/{id}/slack/judgments",
    params: agentIdParamsSchema,
    query: getSlackJudgmentsQuerySchema,
    tag: "Agents",
    summary: "M1's judgments in the agent's Slack channels",
    description:
      "What the conversation layer's first judge (M1) decided in the agent's Slack channels in the last 7 days (`since`), judged records only. Per channel (`channels`, most judgments first): how many judgments had a result (`judgments`), how many of them were `speak`, how many had each reason code (`reasons`, most first; `rate_limited` and `budget_refused` among them), the kind the channel's live binding records and that binding's `m1_judgments_per_hour` (null without one). Then the newest 50 judgments (`recent`); when `reason` names a reason code, `answer` names an answer, or both, the newest 50 of the judgments that have them (an unknown, empty or repeated `reason` or `answer` is 400; the counts above stay whole). Each carries its reason code, its `answer` (what became of a judgment that spoke once the agent's rollout is on, as recorded when its unasked turn ended or when none was made: `replied` and `no_reply` are the turn's decision, not proof that a Slack message was delivered; `no_decision`, `budget_refused`, `source_deleted`, `channel_stopped` or `not_started` say why there was none; null while no result is recorded, including a turn still running) and `url`, the link to the newest message the judgment read, made from its channel and `ts`: the message's text is read in Slack, never here. Records and counts are of the channels the caller may see: a private channel's only while the caller is in it now. Owners, the agent's managers and the people in its managing team and additional teams; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: getSlackJudgmentsResponseSchema,
      description:
        "The judged records of the last 7 days the caller may see, per channel and the newest 50.",
      example: {
        window_days: 7,
        since: "2026-11-18T00:00:00.000Z",
        channels: [
          {
            slack_team_id: "T0123456",
            channel_id: "C0123456",
            channel_kind: "public_channel",
            m1_judgments_per_hour: 12,
            judgments: 3,
            speak: 1,
            reasons: [
              { reason: "human_conversation", count: 2 },
              { reason: "needs_agent", count: 1 },
            ],
          },
        ],
        recent: [
          {
            id: "019a0000-0000-7000-8000-0000000000b1",
            grade: "buffer_m1",
            slack_team_id: "T0123456",
            channel_id: "C0123456",
            ts: "1763942400.000100",
            url: "https://slack.com/archives/C0123456/p1763942400000100",
            outcome: "judged",
            decision: "speak",
            reason: "needs_agent",
            answer: "replied",
            judged_at: "2026-11-24T00:00:05.000Z",
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
});
