import { z } from "zod";
import { auditAuthorKindSchema } from "../access-control/authorization.ts";
import { slackStartChannelSchema } from "../agents/surfaces.ts";
import {
  CONVERSATION_CALL_REFUSED_BY_VALUES,
  INITIATOR_VALUES,
} from "../domain/budget.ts";
import { conversationTurnChannelReadsSchema } from "../domain/channel-reads.ts";
import {
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_END_REASON_VALUES,
  CONVERSATION_TURN_LIMIT_SIDE_VALUES,
  CONVERSATION_TURN_LIMIT_VALUES,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationKindSchema,
} from "../domain/conversation.ts";
import { costUsdSchema } from "../domain/cost.ts";
import {
  agentIdSchema,
  opaqueCursorSchema,
  pageSchema,
  paginationQuerySchema,
  sessionIdSchema,
  userIdSchema,
} from "../shared/ids.ts";
import { namedPeopleSchema, timestampSchema } from "../shared/index.ts";
import { conversationTurnIdSchema } from "../worker-protocol/conversation-turn.ts";
import { taskProposalViewSchema } from "./task-proposals.ts";

// An agent's conversation turns as its admins read them: when, for whom, how
// each ended and what it cost; what was said only where the reader may see
// the conversation itself.

const slackIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const slackTsSchema = z.string().regex(/^\d{1,20}\.\d{1,20}$/);
const countSchema = z.number().int().nonnegative();

/** `conversation_turns.requester_kind` of a turn that ran, as this release knows it. */
export const CONVERSATION_TURN_REQUESTER_KIND_VALUES = [
  "user",
  "slack_user",
  "slack_bot",
  "operator",
  "agent",
  "routine",
] as const;
export type ConversationTurnRequesterKind =
  (typeof CONVERSATION_TURN_REQUESTER_KIND_VALUES)[number];

/** A turn's row past `received`, which only a web input's holder is. */
export const LISTED_CONVERSATION_TURN_STATE_VALUES = [
  "running",
  "decided",
  "no_decision",
  "voided_by_delete",
] as const;

/** Where a turn's conversation is: a channel, or a person's DM with the agent. */
export const CONVERSATION_TURN_PLACE_VALUES = ["channel", "dm"] as const;

/**
 * Why a message or an answer comes with no text: not for this reader
 * (`withheld`: in a channel not confirmed to be theirs to see), Slack's read still on its way (`loading`), Slack could
 * not be read or Werft's copy is gone (`unavailable`), gone from Slack
 * (`deleted`), too far into a long thread for one read to reach, or past the
 * threads one page of the list reads (`not_loaded`).
 */
export const CONVERSATION_TURN_BODY_STATE_VALUES = [
  "withheld",
  "loading",
  "not_loaded",
  "unavailable",
  "deleted",
] as const;
const bodyStateSchema = z.enum(CONVERSATION_TURN_BODY_STATE_VALUES);

/** Only a Werft user is named; a Slack id never leaves Slack. */
const knownConversationTurnRequesterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), user_id: userIdSchema }).strict(),
  z.object({ kind: z.literal("slack_user") }).strict(),
  z.object({ kind: z.literal("slack_bot") }).strict(),
  z.object({ kind: z.literal("operator") }).strict(),
  // The agent's own turn of an unasked message it stepped in for.
  z
    .object({ kind: z.literal("agent") })
    .strict(),
  // A routine's run; which routine stays with the agent's routines.
  z
    .object({ kind: z.literal("routine") })
    .strict(),
]);

const KNOWN_KINDS: readonly string[] = CONVERSATION_TURN_REQUESTER_KIND_VALUES;

/**
 * A later release may store a requester kind this one does not know: the
 * turn still lists, its kind as stored and no id with it, rather than
 * failing the whole page.
 */
export const conversationTurnRequesterSchema = z.union([
  knownConversationTurnRequesterSchema,
  z
    .object({
      kind: z.string().refine((kind) => !KNOWN_KINDS.includes(kind)),
    })
    .strict(),
]);

export const conversationTurnItemSchema = z
  .object({
    id: conversationTurnIdSchema,
    started_at: timestampSchema,
    ended_at: timestampSchema.nullable(),
    state: z.enum(LISTED_CONVERSATION_TURN_STATE_VALUES),
    /**
     * Of a `running` turn: its mention is tried again after a failed try, or
     * still waits long after it came in. Told here though a muted thread is
     * not. Null otherwise; absent from an older server.
     */
    waiting: z.enum(["retrying", "late"]).nullable().optional(),
    /** The limit that ended a `no_decision` turn, and who held it there. */
    limit: z
      .object({
        reached: z.enum(CONVERSATION_TURN_LIMIT_VALUES),
        by: z.enum(CONVERSATION_TURN_LIMIT_SIDE_VALUES),
      })
      .strict()
      .nullable(),
    /**
     * What refused a `no_decision` turn's provider call: its budget
     * account's limit, or a model of unknown price: asked for, or answering
     * a call of its account (with none, its agent) this month.
     */
    refusal: z.enum(CONVERSATION_CALL_REFUSED_BY_VALUES).nullable(),
    /**
     * Beside a `budget` refusal: the call's reserved cost, when only that
     * reserve took the account over its line and what it spent did not.
     * Null otherwise; absent from an older server.
     */
    refusal_reserve_cost_usd: costUsdSchema.nullable().optional(),
    /** Beside it: what was left of the budget; null for an older refusal. */
    budget_left_usd: costUsdSchema.nullable().optional(),
    /**
     * Beside it: other calls held what the call needed until its wait
     * ended. Never from an older server.
     */
    budget_held: z.literal(true).optional(),
    /**
     * Why a `no_decision` turn ended: its runtime's report, the queue's own
     * end, or a call its permit refused. Null for any other turn, and for one
     * that ended before this was kept.
     */
    end_reason: z.enum(CONVERSATION_TURN_END_REASON_VALUES).nullable(),
    /**
     * The engine's own word for an `end_reason`, or the server's for why no
     * next try was made: `provider_refused` when the model connection was
     * refused, `requester_not_allowed` when who asked could not use the agent
     * by then, `requester_unconfirmed` when that could not be told; never a
     * message body.
     */
    end_detail: z
      .string()
      .regex(/^[a-z0-9_]{1,64}$/)
      .nullable(),
    requester: conversationTurnRequesterSchema,
    decision: z.enum(CONVERSATION_TURN_DECISION_VALUES).nullable(),
    /** Its provider calls' models, first used first; no released call's. */
    models: z.array(z.string()),
    /** Summed over its settled calls. */
    input_tokens: countSchema,
    output_tokens: countSchema,
    cost_usd: costUsdSchema,
    /** Calls with no usage report: reserved, in flight, or closed unknown. */
    unpriced_calls: countSchema,
    slack_thread: z
      .object({
        team_id: slackIdSchema,
        channel_id: slackIdSchema,
        thread_ts: slackTsSchema,
        url: z.string().url(),
      })
      .strict()
      .nullable(),
    /**
     * The task a turn that handed its message on went to; for any
     * other turn, the task session open in the turn's thread now.
     */
    thread_task_session_id: sessionIdSchema.nullable(),
    place: z.enum(CONVERSATION_TURN_PLACE_VALUES),
    /**
     * Its Slack channel as the reader may see it: `name` null for a private
     * one they are not in, whose `slack_thread` is null too. Null for a DM
     * and for a channel Slack could not say anything of; absent from an
     * older server and an audit read.
     */
    slack_channel: slackStartChannelSchema.nullable().optional(),
    /**
     * The one line the agent wrote on why it decided as it did, in a turn's
     * own read. Null with no decision or `withheld`, and always in the list.
     */
    decision_reason: z.string().nullable(),
    /**
     * The first part of the message the turn answers, in one line, read as a
     * turn's own read reads it. Null for a turn no message asked for, or whose
     * message Werft holds no record of. In the list alone, and absent from an
     * older server.
     */
    asked: z
      .object({
        body: z.string().nullable(),
        /** Null exactly when `body` is there. */
        body_state: bodyStateSchema.nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * The read tools the turn was let use, each once, first used first: names
     * alone, never what they read. Null for a turn from before they were kept.
     */
    read_tools: z.array(z.string()).nullable(),
    /**
     * In a turn's own read, whether what was said in it is `withheld`; always
     * false in the list, whose `asked` says it.
     */
    withheld: z.boolean(),
  })
  .strict();

export const listConversationTurnsQuerySchema = paginationQuerySchema.extend({
  initiator: z.enum(INITIATOR_VALUES).optional(),
});

export const listConversationTurnsResponseSchema = pageSchema(
  conversationTurnItemSchema,
)
  .extend({ people: namedPeopleSchema })
  .strict();

export const conversationTurnParamsSchema = z.object({
  id: agentIdSchema,
  turn_id: conversationTurnIdSchema,
});

export const auditedConversationParamsSchema = z.object({
  conversation_id: conversationIdSchema,
});

/** Where a message was written. */
export const CONVERSATION_TURN_MESSAGE_SOURCE_VALUES = [
  "web",
  "slack",
] as const;

/**
 * One turn as its row reads, with what was said: the message it answered
 * (a web message's kept text, a Slack message read from Slack each time and
 * never kept) and the agent's answer.
 */
export const readConversationTurnResponseSchema = z
  .object({
    turn: conversationTurnItemSchema,
    /** The message the turn answered; none for a turn queued before inputs were kept. */
    messages: z.array(
      z
        .object({
          id: conversationInputIdSchema,
          source: z.enum(CONVERSATION_TURN_MESSAGE_SOURCE_VALUES),
          sent_at: timestampSchema,
          body: z.string().nullable(),
          /** Null exactly when `body` is there. */
          body_state: bodyStateSchema.nullable(),
          /** Its place in Slack; a web message's once Slack mirrors it. */
          slack: z
            .object({ ts: slackTsSchema, url: z.string().url() })
            .strict()
            .nullable(),
        })
        .strict(),
    ),
    /**
     * A Slack message the turn answered whose record Werft has let go: its
     * text is Slack's alone. `slack` is its place, null when the turn kept
     * none. Absent from an older server.
     */
    slack_only: z
      .object({
        slack: z
          .object({ ts: slackTsSchema, url: z.string().url() })
          .strict()
          .nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * A `reply` decision's answer, or the words a `propose_task` or
     * `propose_routine` decision proposed with; null for any other turn.
     */
    answer: z
      .object({
        body: z.string().nullable(),
        body_state: bodyStateSchema.nullable(),
      })
      .strict()
      .nullable(),
    /**
     * A `propose_task` turn's proposal and what came of it; null for any
     * other turn. Absent from an older server.
     */
    proposal: taskProposalViewSchema.nullable().optional(),
    /**
     * The places in repositories the agent's own turn read, first read
     * first, as the server saw them: never what was read. None for a turn
     * that read no repository; null or absent from an older server.
     */
    repository_reads: z
      .array(
        z
          .object({
            // tree, file, pull_request, ci_status, ci_log, or one a later
            // release added.
            kind: z.string(),
            /** The catalog id, as a task draft's repository names it. */
            repository: z.string(),
            path: z.string().nullable(),
            /** A pull request's, or a CI run's. */
            number: z.number().int().positive().nullable(),
            commit: z.string().nullable(),
            read_at: timestampSchema,
          })
          .strict(),
      )
      .nullable()
      .optional(),
    /**
     * The chat's other channels the turn read, or was refused, first read
     * first: never what a post said. Absent from an older server.
     */
    channel_reads: conversationTurnChannelReadsSchema.optional(),
  })
  .strict();

// The route's description says what the two added values mean.
const auditedBodyStateSchema = z.enum([
  ...CONVERSATION_TURN_BODY_STATE_VALUES,
  "hidden",
  "no_access",
]);
const slackAuthorKindSchema = auditAuthorKindSchema.nullable().optional().meta({
  description:
    "Who wrote the text in Slack: a member of the company, a `guest`, someone of another organization (`external`), or `unconfirmed` when Slack did not say. Null for a text written in the console and while `body` is null. Absent from a server before the field.",
});

/**
 * One turn as an audit read shows it: the turn's own read, never withheld,
 * with the sessions its thread opened.
 */
export const auditedConversationTurnSchema = readConversationTurnResponseSchema
  .omit({ slack_only: true })
  .extend({
    messages: z.array(
      readConversationTurnResponseSchema.shape.messages.element
        .extend({
          body_state: auditedBodyStateSchema.nullable(),
          author_kind: slackAuthorKindSchema,
        })
        .strict(),
    ),
    /**
     * A Slack message whose record Werft has let go, read from its place in
     * Slack; null for any other turn.
     */
    slack_only: z
      .object({
        slack: z
          .object({ ts: slackTsSchema, url: z.string().url() })
          .strict()
          .nullable(),
        body: z.string().nullable(),
        /** Null exactly when `body` is there. */
        body_state: auditedBodyStateSchema.nullable(),
        author_kind: slackAuthorKindSchema,
      })
      .strict()
      .nullable(),
    session_ids: z.array(sessionIdSchema).meta({
      description: "Sessions this turn's thread opened or messaged.",
    }),
  })
  .strict();

export const conversationAuditReadResponseSchema = z
  .object({
    conversation: z
      .object({
        id: conversationIdSchema,
        kind: conversationKindSchema,
        agent_id: agentIdSchema,
      })
      .strict(),
    items: z.array(auditedConversationTurnSchema),
    next_cursor: opaqueCursorSchema.nullable(),
  })
  .strict();

export type AuditedConversationTurn = z.infer<
  typeof auditedConversationTurnSchema
>;
export type ConversationAuditReadResponse = z.infer<
  typeof conversationAuditReadResponseSchema
>;

export type ConversationTurnPlace =
  (typeof CONVERSATION_TURN_PLACE_VALUES)[number];
export type ConversationTurnBodyState =
  (typeof CONVERSATION_TURN_BODY_STATE_VALUES)[number];
export type ReadConversationTurnResponse = z.infer<
  typeof readConversationTurnResponseSchema
>;
export type ConversationTurnRequester = z.infer<
  typeof conversationTurnRequesterSchema
>;
export type ConversationTurnItem = z.infer<typeof conversationTurnItemSchema>;
export type ListConversationTurnsQuery = z.infer<
  typeof listConversationTurnsQuerySchema
>;
export type ListConversationTurnsResponse = z.infer<
  typeof listConversationTurnsResponseSchema
>;
