import {
  agentIdParamsSchema,
  auditedConversationParamsSchema,
  conversationAuditReadRequestSchema,
  conversationAuditReadResponseSchema,
  conversationTurnParamsSchema,
  listConversationTurnsQuerySchema,
  listConversationTurnsResponseSchema,
  readConversationTurnResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID } from "../shared.ts";

export const conversationTurnsApi = defineApi({
  listConversationTurns: {
    method: "get",
    path: "/v1/agents/{id}/conversation-turns",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's conversation turns, newest first",
    description:
      "The agent's conversation turns, newest `started_at` first (ties by `id`, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. A turn that is still `running` shows with what it has so far. Each item says when the turn started and ended, its `state` (`running`, `decided`, `no_decision` or `voided_by_delete`: a message it read was deleted before its result was written), the `limit` that ended a `no_decision` turn and who held it there (`runner` or `server`), the `refusal` of a `no_decision` turn whose provider call was refused for its budget (`budget`: its budget account's limit; `unknown_price_tokens`: the call's model has no known price, or a call of its account, with none of its agent, was marked as of unknown price this month; null otherwise), the `end_reason` of a `no_decision` turn (its runtime's report: `completed_no_decision`, `engine_failed`, `runtime_failed`, `interrupted` or the limit it cut at; the queue's own end: `not_taken`, `stale`, `lease_expired`, `emergency_stopped`, `rollout_lowered` or `dm_turned_off`; `not_queued` when it was never queued; `budget` or `concurrency` when its permit refused a call; `gave_up_after_retries` on the last try of a message whose tries were all used, in place of why that try ended) and its `end_detail`, the engine's own word for it, or `output_blocked` when the model provider's content filter stopped the answer (it is not tried again), `provider_refused` when a person's message went unanswered because the model provider refused the connection's key or model, `requester_not_allowed` when the person who asked could not use the agent as their message was about to be answered or tried again, `requester_unconfirmed` when that could not be told, or `agent_inactive`, `channel_stopped` or `rollout_off` when the agent was paused, could not be used in the channel or had its conversations off by then, or `turn_unread` when no server new enough to read the queued turn was running (never a message body); both null for any other turn and for one that ended before they were kept, its `decision` (`reply`, `route_to_task`, `spawn_task` or `no_reply`; `propose_task` for the agent's own turn that proposed a task in its thread, which starts nothing until a person starts it; `introduce` for the agent's own turn that introduced it in a channel a person invited it to, which starts nothing; `propose_routine` for a person's turn in a Slack channel that drafted the routine they asked for, which runs nothing until someone starts it; null without one) and its `requester`: `kind` always (`user`, `slack_user`, `slack_bot`, `operator` or `agent`, or a kind a later release added, as stored and with nothing beside it), and `user_id` only for a Werft user; no Slack id is returned. `people` names those users of the page's own turns; a turn left out of the page adds no one, and a guest is told no names. `models` are its provider calls' models, first used first (a call whose token was released unused is not one); `input_tokens` and `output_tokens` (uncached input and output, cache reads and writes not included) sum its settled calls, `cost_usd` those and the late reports of calls closed with their end unknown (a report that came after the close, as the usage reads add it), and `unpriced_calls` counts the calls with no usage report yet (reserved, in flight, or closed with their end unknown and no report since), so the sums can still grow. `slack_thread` is the Slack thread the turn is in, with its `url`; null for a web topic. `thread_task_session_id` is, for a `route_to_task` turn whose message was handed on, the task session it went to; for any other turn, the task session open in that thread now (its open Slack link); null when there is none. `place` is `channel` or `dm`. `slack_channel` is the Slack channel of a `channel` turn as the caller may see it, as GET /v1/sessions/{id} gives a session's: a private channel's `name` goes only to its members, and is null to anyone else, with `slack_thread` null too; `slack_channel` is null for a DM and for a channel Slack could not say anything of (deleted, or Slack did not answer). `read_tools` are the read tools the turn was let use (such as `read_thread`, `read_turns`), each once, first used first: names alone, never what they read; null for a turn from before they were kept. `asked` is the first part of the message the turn answered, on one line (at most 120 characters, then `…`), read as GET /v1/agents/{id}/conversation-turns/{turn_id} reads the message: with no `body`, `body_state` says why, as there, and also `withheld` for a turn in a private channel the caller is not in or in one Slack could not say anything of, and `not_loaded` for a Slack message past the threads one page reads (that turn's own read has it); `asked` is null for a turn whose input was not a message or whose Slack message's record Werft has let go, and an older server leaves it out. `decision_reason` is always null here, and `withheld` always false. The whole message, the reply and the `decision_reason` are returned by GET /v1/agents/{id}/conversation-turns/{turn_id} alone. An unasked message the agent stepped in for and then left unanswered is not listed (the judgments' list links it); one it answered, or still running, is. `initiator` keeps the turns of one side of the usage split, by the budget root the turn is charged to: `person` is root `user` and `key` (a key a person made), `agent` is root `none` and `slack_bot` (no person asked); the two add up to every turn listed. Only the turns of conversations the caller may view are listed: a DM's to its person alone, a private channel's (or one no binding calls public) to its members now; the others are left out without a line or a count. Owners, the agent's managers and the people in its managing team and additional teams; API keys are refused. It changes nothing.",
    auth: "session",
    query: listConversationTurnsQuerySchema,
    success: {
      status: 200,
      schema: listConversationTurnsResponseSchema,
      description:
        "A page of the agent's conversation turns the caller may see.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-0000000000c1",
            started_at: "2026-11-24T00:00:00.000Z",
            ended_at: "2026-11-24T00:00:09.000Z",
            state: "decided",
            limit: null,
            refusal: null,
            end_reason: null,
            end_detail: null,
            requester: {
              kind: "user",
              user_id: "019a0000-0000-7000-8000-0000000000a1",
            },
            decision: "reply",
            models: ["claude-sonnet-5-6"],
            input_tokens: 900,
            output_tokens: 40,
            cost_usd: "0.003300",
            unpriced_calls: 0,
            slack_thread: {
              team_id: "T0123456",
              channel_id: "C0123456",
              thread_ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
            thread_task_session_id: null,
            place: "channel",
            asked: {
              body: "How are staging deploys configured?",
              body_state: null,
            },
            decision_reason: null,
            read_tools: ["read_thread"],
            withheld: false,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  readConversationTurn: {
    method: "get",
    path: "/v1/agents/{id}/conversation-turns/{turn_id}",
    params: conversationTurnParamsSchema,
    tag: "Agents",
    summary: "One conversation turn, with what was said",
    description:
      "One turn of the agent, as GET /v1/agents/{id}/conversation-turns lists it (`turn`), with the message it answered and its answer. A turn that list would not show (another agent's, one of a conversation the caller may not view, a web message's holder row, an unasked message left unanswered, or none) answers 404. `messages` holds the message the turn answered (none for a turn whose input was not a message): its `id`, `source` (`web`, written in the console, or `slack`), `sent_at`, and `body`. A web message's text is Werft's own and kept; a Slack message's is not stored, so it is read from Slack on each request and kept nowhere. With no `body`, `body_state` says why: `withheld` (the turn is in a private channel the caller is not in, or in one Slack could not say anything of), `loading` (Slack's read still on its way; read again), `unavailable` (Slack could not be read, or a web message's kept text is gone) or `deleted` (gone from Slack). `slack` is its place in Slack with a `url` (a web message's once Slack mirrors it). A Slack message whose record Werft has let go since is not in `messages`: `slack_only` says the turn answered one, its text Slack's alone, with its `slack` place and `url` (null when the turn kept none); it is null for any other turn, and an older server leaves it out. `answer` is a `reply` decision's text (null for any other decision), with the same `body_state` when it has no `body`. `repository_reads` are the places in repositories the agent's own turn read, first read first, as the server saw them and never what was read: each with its `kind` (`tree`, `file`, `pull_request`, `ci_status` or `ci_log`, or a kind a later release added), the `repository` catalog id, and its `path`, `number` (a pull request's or a CI run's) and `commit` where the kind has one, and `read_at`; none for a turn that read no repository, and an older server leaves it out. `channel_reads` are the turn's reads of the chat's other channels, first read first and never what a post said: each of `items` with its `channel` (`id` and `name`; null when the read was refused without saying of which channel), `method` (`history` or `search`, or one a later release added), the period read (`since`, `until`; null for a search), how many `posts`, `refused` (why it was not read or not used; null for one that was) and `read_at`. A read of a channel the caller may not see is only counted, in `hidden`; an older server leaves it out. Of a turn whose message is `withheld` the answer is too, `turn.withheld` is true, `turn.decision_reason`, `proposal` and `repository_reads` are null, and `channel_reads` is left out. Of a turn told of a package update's session, a guest gets no `decision_reason` or `proposal`, and an `answer` only where it is a reply; one that proposed a routine is not listed to them and answers 404. The turn is the conversation's: a DM's is its person's alone, a private channel's (or one no binding calls public) its members' now, as the conversation's own view is judged, and that decision is recorded. Owners, the agent's managers and the people in its managing team and additional teams; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: readConversationTurnResponseSchema,
      description: "The turn, its message and its answer.",
      example: {
        turn: {
          id: "019a0000-0000-7000-8000-0000000000c1",
          started_at: "2026-11-24T00:00:00.000Z",
          ended_at: "2026-11-24T00:00:09.000Z",
          state: "decided",
          limit: null,
          refusal: null,
          end_reason: null,
          end_detail: null,
          requester: {
            kind: "user",
            user_id: "019a0000-0000-7000-8000-0000000000a1",
          },
          decision: "reply",
          models: ["claude-sonnet-5-6"],
          input_tokens: 900,
          output_tokens: 40,
          cost_usd: "0.003300",
          unpriced_calls: 0,
          slack_thread: {
            team_id: "T0123456",
            channel_id: "C0123456",
            thread_ts: "1763942400.000100",
            url: "https://slack.com/archives/C0123456/p1763942400000100",
          },
          thread_task_session_id: null,
          place: "channel",
          decision_reason: "Asked how staging deploys are configured",
          read_tools: ["read_thread"],
          withheld: false,
        },
        messages: [
          {
            id: "019a0000-0000-7000-8000-0000000000e1",
            source: "slack",
            sent_at: "2026-11-24T00:00:00.000Z",
            body: "How is the staging deploy configured?",
            body_state: null,
            slack: {
              ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
          },
        ],
        answer: {
          body: "Staging deploys from the main branch on every merge.",
          body_state: null,
        },
      },
    },
    errors: [401, 403, 404, 503],
  },
  auditReadConversation: {
    method: "post",
    path: "/v1/conversations/{conversation_id}/audit-read",
    params: auditedConversationParamsSchema,
    tag: "Owner",
    summary: "Read a DM or private channel conversation, with a reason",
    description:
      "The workspace's primary owner only, signed in; other owners, members and API keys get `403`. Returns the turns of one row of `GET /v1/workspace/audit-targets`, a thread or topic named by `topic_id` or what was written in none, hidden or not, newest first, `limit` per page (default 50). Each turn reads as `GET /v1/agents/{id}/conversation-turns/{turn_id}` gives it, with nothing withheld, and adds `session_ids`: the sessions its thread opened or handed the message to, which a session audit read opens. A web message's text is Werft's own. A Slack message's text is not stored, so it is read from Slack on each request, and `body_state` says why when it cannot be read: `deleted` in Slack; `no_access` when the agent's app was removed from the channel or uninstalled; `loading`, `not_loaded` or `unavailable` otherwise. What guests, people of another organization and people of a channel shared with one wrote is shown here too, unlike in every other read, and `author_kind` says who wrote each Slack message: `member`, `guest`, `external`, or `unconfirmed` when Slack did not say. None of it is stored or given to an agent. `slack_only` is a Slack message whose record Werft has let go, read the same way. Only the message a turn answered is shown, not other posts it read as context. While the workspace's `audit_slack_text_hidden` setting is on, a Slack message is not read at all: its `body_state` is `hidden` and `slack` still links to it.\n\nSend `justification_category`, `justification` and `justification_reference` with every request, next pages included, as for `POST /v1/sessions/{id}/audit-read`. A refused request reads nothing, from Slack included. Allowed and refused reads are each recorded. It only reads: there is no search by text and no way to read several threads at once.",
    auth: "session",
    body: conversationAuditReadRequestSchema,
    requestExample: {
      topic_id: "019a0000-0000-7000-8000-0000000000f2",
      justification_category: "security_incident",
      justification: "Checking a leaked token",
      justification_reference: "SEC-12",
    },
    success: {
      status: 200,
      schema: conversationAuditReadResponseSchema,
      description: "One page of the conversation's turns.",
      example: {
        conversation: {
          id: "019a0000-0000-7000-8000-0000000000f1",
          kind: "dm",
          agent_id: EXAMPLE_AGENT_ID,
        },
        items: [],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
