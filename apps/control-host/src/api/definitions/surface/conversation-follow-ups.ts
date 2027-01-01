import { agentIdParamsSchema } from "@werft-ai/contracts";
import {
  cancelFollowUpResponseSchema,
  followUpParamsSchema,
  listFollowUpsQuerySchema,
  listFollowUpsResponseSchema,
} from "@werft-ai/contracts/follow-ups-api";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

export const conversationFollowUpsApi = defineApi({
  listAgentFollowUps: {
    method: "get",
    path: "/v1/agents/{id}/follow-ups",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The follow-ups the agent set in its threads, newest first",
    description:
      "The follow-ups the agent's conversation turns set: each a line to look at a Slack thread again at `due_at`, one open per thread. Newest `created_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100); pass `next_cursor` back as `cursor`, null on the last page, and a cursor that does not decode answers 400. `state` keeps those still open (`pending` or `held`) or those `ended` (`woken`, `cancelled`, `replaced` by another set in its thread, or `dropped` with its `end_reason`); without it, both. Each says when it was set, when it is due, when it was held (`held_at`) and when it ended, who asked first (`asked_by`: a Werft user with `user_id`, or `slack_user` with no Slack id), who cancelled it from the console (`ended_by_user_id`), the turn that set it and the turn it woke, and its Slack thread with a `url`. `note` is what the agent wrote it would check, kept while open and where it ended as `work_closed`: the session a person stopped closed before anyone wrote there again; `withheld` is always false. Whoever may see the agent reads the follow-ups of the conversations they may view, owners too: a private channel's (or one no binding calls public) only while they are a member now. `pending_count` counts the open follow-ups the caller sees, whatever the page holds. Whoever may not see the agent gets 404. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    query: listFollowUpsQuerySchema,
    success: {
      status: 200,
      schema: listFollowUpsResponseSchema,
      description: "A page of the agent's follow-ups the caller may see.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-0000000000f1",
            state: "pending",
            end_reason: null,
            due_at: "2026-11-25T00:00:00.000Z",
            created_at: "2026-11-24T00:00:09.000Z",
            ended_at: null,
            held_at: null,
            asked_by: {
              kind: "user",
              user_id: "019a0000-0000-7000-8000-0000000000a1",
            },
            ended_by_user_id: null,
            armed_turn_id: "019a0000-0000-7000-8000-0000000000c1",
            woken_turn_id: null,
            slack_thread: {
              team_id: "T0123456",
              channel_id: "C0123456",
              thread_ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
            note: "Check whether the pull request merged",
            withheld: false,
          },
        ],
        next_cursor: null,
        pending_count: 1,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  cancelAgentFollowUp: {
    method: "post",
    path: "/v1/agents/{id}/follow-ups/{follow_up_id}/cancel",
    params: followUpParamsSchema,
    tag: "Agents",
    summary: "Cancel an open follow-up",
    description:
      "Cancels the follow-up: it ends `cancelled` with `end_reason` `cancelled_by_person`, its note cleared, and does not wake. Those with `routine.pause` on the agent may cancel any of its follow-ups, and the person who asked first (`asked_by.user_id`) their own; anyone else who may see the agent gets 403, and whoever may not, or a follow-up of another agent or none, 404. Writes a `cancel_follow_up` receipt on the agent. Two cancels at once end it once: a follow-up that had ended already, however it ended, is returned as it is with `receipt_id` null and nothing written. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: cancelFollowUpResponseSchema,
      description: "Cancelled; the receipt, or null when it had ended already.",
      example: {
        follow_up: {
          id: "019a0000-0000-7000-8000-0000000000f1",
          state: "cancelled",
          end_reason: "cancelled_by_person",
          due_at: "2026-11-25T00:00:00.000Z",
          created_at: "2026-11-24T00:00:09.000Z",
          ended_at: "2026-11-24T01:00:00.000Z",
          held_at: null,
          asked_by: {
            kind: "user",
            user_id: "019a0000-0000-7000-8000-0000000000a1",
          },
          ended_by_user_id: "019a0000-0000-7000-8000-0000000000a1",
          armed_turn_id: "019a0000-0000-7000-8000-0000000000c1",
          woken_turn_id: null,
          slack_thread: {
            team_id: "T0123456",
            channel_id: "C0123456",
            thread_ts: "1763942400.000100",
            url: "https://slack.com/archives/C0123456/p1763942400000100",
          },
          note: null,
          withheld: false,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
