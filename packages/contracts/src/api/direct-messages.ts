import { z } from "zod";
import {
  budgetLinePercentSchema,
  CONVERSATION_CALL_REFUSED_BY_VALUES,
} from "../domain/budget.ts";
import { toldChannelsReadSchema } from "../domain/channel-reads.ts";
import {
  CONVERSATION_INPUT_SLACK_MIRROR_VALUES,
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_LIMIT_VALUES,
  conversationInputIdSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import { costUsdSchema } from "../domain/cost.ts";
import { CONVERSATION_DELETION_VALUES } from "../domain/hidden-conversations.ts";
import { messageFileSchema } from "../domain/message-files.ts";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  sessionIdSchema,
  timestampSchema,
} from "../shared/ids.ts";
import { conversationTurnIdSchema } from "../worker-protocol/conversation-turn.ts";

// A person's own DM with an agent, as the web reads it back: the topics, each
// topic's messages and the turns that answered them. Werft's rows only; what a
// person wrote in Slack is not stored, so it comes with no body here.

const slackTsSchema = z.string().regex(/^\d{1,20}\.\d{1,20}$/);
const slackLinkSchema = z.object({ url: z.string().url() }).strict();

/** Where a message was written. */
export const DM_MESSAGE_SOURCE_VALUES = ["web", "slack"] as const;

/**
 * Why a message comes with no body. `not_loaded`: Slack's text is not read
 * for this answer; a Slack message's preview in the topic list is always so,
 * and in a topic's read a Slack message the thread's read did not get to
 * (a smaller `limit` or a `cursor` asks of fewer at once).
 * `unavailable`: a web message whose kept text is gone, in the topic list's
 * preview and a topic's read alike, or a Slack message a topic's read could
 * not read from Slack. `loading`: a topic's read did not wait out a slow
 * Slack; reading the topic again brings it. `deleted`: gone from Slack.
 */
export const DM_BODY_STATE_VALUES = [
  "not_loaded",
  "loading",
  "unavailable",
  "deleted",
] as const;

/** A web message's Slack mirror: the input's own states, and `posted` once Slack placed it. */
export const DM_MIRROR_VALUES = [
  ...CONVERSATION_INPUT_SLACK_MIRROR_VALUES,
  "posted",
] as const;

/** `waiting` in the queue, `running` on a runtime, `ended` with its record written or its queue entry closed. */
export const DM_TURN_STATE_VALUES = ["waiting", "running", "ended"] as const;

/** Why a turn still waits; `queued`: behind other turns for a runtime. */
export const DM_TURN_WAIT_REASON_VALUES = ["queued"] as const;

/**
 * How a turn ended: `decided` (see its decision); `deleted`, a message it read
 * was deleted first; a refused provider call (`budget`, `unknown_price_tokens`);
 * one of its bounds (`model_call_limit`, `tool_call_limit`, `time_limit`);
 * no runtime took it in time (`not_taken`); the runtime that took it went
 * silent (`lease_expired`); an owner's stop or the rollout's lowering
 * (`stopped`); the agent's one-to-one conversations turned off before it
 * started (`dm_turned_off`); the model provider's content filter stopped the
 * answer (`output_blocked`); or any other failure (`failed`).
 */
export const DM_TURN_END_REASON_VALUES = [
  "decided",
  "deleted",
  ...CONVERSATION_CALL_REFUSED_BY_VALUES,
  ...CONVERSATION_TURN_LIMIT_VALUES,
  "not_taken",
  "lease_expired",
  "stopped",
  "dm_turned_off",
  "output_blocked",
  "failed",
] as const;
export type DmTurnEndReason = (typeof DM_TURN_END_REASON_VALUES)[number];

/**
 * Why a web message no turn answered was not started: the refusal its turn
 * start gave, kept with the message whatever the agent is now. One whose
 * start kept none, sent before refusals were kept, is read from the agent as
 * it is now and the message's text: the first that a web input's turn start
 * would refuse it for, in that start's order. `dm_off`: the agent's
 * one-to-one conversations are off. `too_long`: its text is past a turn's
 * input. `can_start`, only for one whose refusal was not kept: nothing stops
 * it now, so sending it again under its client message id starts it.
 */
export const DM_NOT_STARTED_REASON_VALUES = [
  "agent_deleted",
  "agent_archived",
  "agent_paused",
  "dm_off",
  "rollout_not_on",
  "no_active_settings",
  "connection_unavailable",
  "too_long",
  "can_start",
] as const;
export type DmNotStartedReason = (typeof DM_NOT_STARTED_REASON_VALUES)[number];

/**
 * Why the work a web message asked for did not start; the message and its
 * files stay in the DM. `no_right`: its person may not start the agent's
 * sessions. `budget`: the agent has none left for the month. `stopped`: an
 * emergency stop is on. `unclear`: the message does not say what to do, and
 * there is no draft of it to start. `late`: over a day had passed since it was
 * decided or its draft started. `failed`: any other reason.
 */
export const DM_TASK_REFUSED_VALUES = [
  "no_right",
  "budget",
  "stopped",
  "unclear",
  "late",
  "failed",
] as const;
export type DmTaskRefused = (typeof DM_TASK_REFUSED_VALUES)[number];

/** `open` for its person to start; `accepted`, its session about to open. */
export const DM_TASK_DRAFT_STATE_VALUES = ["open", "accepted"] as const;

/** Characters of a web message's first line a topic's preview keeps. */
export const DM_TOPIC_PREVIEW_CHARS = 200;

export const dmTurnSchema = z
  .object({
    id: conversationTurnIdSchema,
    /** Its try at the message, from 1; null for a turn queued before tries were kept. */
    attempt: z.number().int().positive().nullable(),
    state: z.enum(DM_TURN_STATE_VALUES),
    waiting: z
      .object({
        since: timestampSchema,
        reason: z.enum(DM_TURN_WAIT_REASON_VALUES),
      })
      .strict()
      .nullable(),
    started_at: timestampSchema,
    ended_at: timestampSchema.nullable(),
    decision: z.enum(CONVERSATION_TURN_DECISION_VALUES).nullable(),
    end_reason: z.enum(DM_TURN_END_REASON_VALUES).nullable(),
    /**
     * Beside a `budget` end: only the call's reserved cost took the budget
     * over its line and what it spent did not. Never from an older server.
     */
    budget_short: z.literal(true).optional(),
    /**
     * With `budget_short`, other calls held what the call needed until its
     * wait ended. Never from an older server.
     */
    budget_held: z.literal(true).optional(),
    /**
     * With `budget_short`, that cost and what was left of the budget, for
     * who may read the agent's budget. Null otherwise; absent from an older
     * server.
     */
    refusal_reserve_cost_usd: costUsdSchema.nullable().optional(),
    budget_left_usd: costUsdSchema.nullable().optional(),
    /** Beside what was left: the share of the budget it was left of. */
    budget_line_percent: budgetLinePercentSchema.nullable().optional(),
    /** A `reply` decision's text. */
    answer: z.string().nullable(),
    /**
     * The channels the answer was made from; null for none. Absent from an
     * older server.
     */
    channels_read: toldChannelsReadSchema.nullable().optional(),
    /**
     * The answer was not posted to Slack, as a day had passed since it was
     * given. Absent otherwise, and from an older server.
     */
    slack_late: z.literal(true).optional(),
    /**
     * A `spawn_task` or `route_to_task` decision whose message no session
     * took: why. Absent otherwise, and from an older server.
     */
    task_refused: z.enum(DM_TASK_REFUSED_VALUES).optional(),
    /**
     * The draft of the work a `spawn_task` decision's message does not itself
     * say, until its session opens: nothing starts until its person starts it.
     * Absent otherwise, and from an older server.
     */
    task_draft: z
      .object({
        /** Once accepted, the text they accepted. */
        text: z.string(),
        /** The repository it works in, by name; null for none. */
        repository: z.string().nullable(),
        state: z.enum(DM_TASK_DRAFT_STATE_VALUES),
      })
      .strict()
      .optional(),
  })
  .strict();

export const dmMessageSchema = z
  .object({
    /** The input it is; null for a turn queued before inputs were kept. */
    id: conversationInputIdSchema.nullable(),
    source: z.enum(DM_MESSAGE_SOURCE_VALUES),
    sent_at: timestampSchema,
    body: z.string().nullable(),
    /** Null exactly when `body` is there. */
    body_state: z.enum(DM_BODY_STATE_VALUES).nullable(),
    /** Its place in Slack; a web message's once its mirror is posted. */
    slack: z
      .object({ ts: slackTsSchema, url: z.string().url() })
      .strict()
      .nullable(),
    /** A web message's alone. */
    mirror: z.enum(DM_MIRROR_VALUES).nullable(),
    /** A web message no turn answered: why. Null otherwise. */
    not_started: z
      .object({ reason: z.enum(DM_NOT_STARTED_REASON_VALUES) })
      .strict()
      .nullable(),
    /**
     * The files sent with a web message, whose names are the last line of
     * `body`. Absent when there are none, and from an older server.
     */
    files: z.array(messageFileSchema).min(1).optional(),
    /** Its tries, first first. */
    turns: z.array(dmTurnSchema),
  })
  .strict();

/**
 * Some turn of it waits or runs, or decided on a session not opened yet: the
 * web reads it again until none does.
 */
const openSchema = z.boolean();

/**
 * The task session a topic's Slack thread opened, for a topic no conversation
 * turn answered (an agent whose conversations were not on took it as a task).
 * Null otherwise, and when the thread opened none.
 */
const taskSessionSchema = sessionIdSchema.nullable();

export const dmTopicItemSchema = z
  .object({
    id: conversationTopicIdSchema,
    started_at: timestampSchema,
    last_activity_at: timestampSchema,
    first_message: z
      .object({
        source: z.enum(DM_MESSAGE_SOURCE_VALUES),
        /** A web message's first line, cut to DM_TOPIC_PREVIEW_CHARS. */
        preview: z.string().nullable(),
        body_state: z.enum(DM_BODY_STATE_VALUES).nullable(),
      })
      .strict()
      .nullable(),
    open: openSchema,
    last_turn: z
      .object({
        state: z.enum(DM_TURN_STATE_VALUES),
        decision: z.enum(CONVERSATION_TURN_DECISION_VALUES).nullable(),
        end_reason: z.enum(DM_TURN_END_REASON_VALUES).nullable(),
      })
      .strict()
      .nullable(),
    slack_thread: slackLinkSchema.nullable(),
    task_session_id: taskSessionSchema,
  })
  .strict();

/** The agent's one-to-one conversations are on: a new message may be sent. */
const dmEnabledSchema = z.boolean();

/**
 * The agent's conversation rollout is on: a new message's turn may start.
 * False reads as `not_started` `rollout_not_on`; an older server leaves it out.
 */
const rolloutOnSchema = z.boolean().optional();

export const listDmTopicsQuerySchema = paginationQuerySchema;
export const listDmTopicsResponseSchema = pageSchema(dmTopicItemSchema)
  .extend({ dm_enabled: dmEnabledSchema, rollout_on: rolloutOnSchema })
  .strict();

export const dmTopicParamsSchema = z.object({
  id: agentIdSchema,
  topic_id: conversationTopicIdSchema,
});
export const readDmTopicQuerySchema = paginationQuerySchema;
export const readDmTopicResponseSchema = z
  .object({
    topic: z
      .object({
        id: conversationTopicIdSchema,
        started_at: timestampSchema,
        open: openSchema,
        slack_thread: slackLinkSchema.nullable(),
        task_session_id: taskSessionSchema,
      })
      .strict(),
    /** Oldest first; `next_cursor` reads the ones before. */
    messages: z.array(dmMessageSchema),
    next_cursor: z.string().min(1).nullable(),
    dm_enabled: dmEnabledSchema,
    rollout_on: rolloutOnSchema,
  })
  .strict();

/** A message read across the DM's topics: which topic it is in, and what it opened. */
export const dmConversationMessageSchema = dmMessageSchema
  .extend({
    topic_id: conversationTopicIdSchema,
    /**
     * The sessions this message opened, in the order they opened: only those
     * the DM's person may read now, so one they lost access to is left out.
     */
    session_ids: z.array(sessionIdSchema),
  })
  .strict();

export const dmHiddenTopicSchema = z
  .object({
    topic_id: conversationTopicIdSchema,
    started_at: timestampSchema,
    hidden_at: timestampSchema,
    /** Its content is being deleted, or is; nothing brings it back. */
    deletion: z.enum(CONVERSATION_DELETION_VALUES).nullable(),
    in_slack: z.boolean(),
  })
  .strict();

export const listDmMessagesQuerySchema = paginationQuerySchema;
export const listDmMessagesResponseSchema = z
  .object({
    /** Every topic's messages, oldest first; `next_cursor` reads the ones before. */
    messages: z.array(dmConversationMessageSchema),
    next_cursor: z.string().min(1).nullable(),
    /**
     * The DM's hidden topics, on every page, oldest first: nothing of
     * them is among the messages. An older server leaves it out.
     */
    hidden_topics: z.array(dmHiddenTopicSchema).optional(),
    /** A turn of any topic waits or runs, on this page or not. */
    open: openSchema,
    dm_enabled: dmEnabledSchema,
    rollout_on: rolloutOnSchema,
  })
  .strict();

export type DmConversationMessage = z.infer<typeof dmConversationMessageSchema>;
export type DmHiddenTopic = z.infer<typeof dmHiddenTopicSchema>;
export type ListDmMessagesQuery = z.infer<typeof listDmMessagesQuerySchema>;
export type ListDmMessagesResponse = z.infer<
  typeof listDmMessagesResponseSchema
>;
export type DmTurn = z.infer<typeof dmTurnSchema>;
export type DmMessage = z.infer<typeof dmMessageSchema>;
export type DmTopicItem = z.infer<typeof dmTopicItemSchema>;
export type ListDmTopicsQuery = z.infer<typeof listDmTopicsQuerySchema>;
export type ListDmTopicsResponse = z.infer<typeof listDmTopicsResponseSchema>;
export type ReadDmTopicQuery = z.infer<typeof readDmTopicQuerySchema>;
export type ReadDmTopicResponse = z.infer<typeof readDmTopicResponseSchema>;
