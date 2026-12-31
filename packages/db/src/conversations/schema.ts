import {
  type AnswerChannelsRead,
  BUDGET_ROOT_KIND_VALUES,
  type BudgetRootKind,
  CHANNEL_READ_METHOD_VALUES,
  CHANNEL_READ_REFUSAL_VALUES,
  CHANNEL_SUMMARY_LINE_TEXT_MAX,
  type ChannelReadMethod,
  type ChannelReadRefusal,
  CONVERSATION_CALL_REFUSED_BY_VALUES,
  CONVERSATION_CHANNEL_STATE_VALUES,
  CONVERSATION_INPUT_SLACK_MIRROR_VALUES,
  CONVERSATION_KIND_VALUES,
  CONVERSATION_PROPOSAL_EFFECT_VALUES,
  CONVERSATION_ROUTE_EFFECT_VALUES,
  CONVERSATION_ROUTINE_PROPOSAL_EFFECT_VALUES,
  CONVERSATION_TASK_EFFECT_VALUES,
  CONVERSATION_TURN_CALL_REFUSAL_VALUES,
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_END_REASON_VALUES,
  CONVERSATION_TURN_LIMIT_SIDE_VALUES,
  CONVERSATION_TURN_LIMIT_VALUES,
  CONVERSATION_TURN_ORIGIN_VALUES,
  CONVERSATION_TURN_PRIORITY_CLASS_VALUES,
  CONVERSATION_TURN_REASON_MAX,
  CONVERSATION_TURN_STATE_VALUES,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationCallKey,
  type ConversationCallRefusedBy,
  type ConversationChannelState,
  type ConversationId,
  type ConversationInputId,
  type ConversationInputSlackMirror,
  type ConversationKind,
  type ConversationProposalEffect,
  type ConversationRouteEffect,
  type ConversationRoutineProposalEffect,
  type ConversationTaskEffect,
  type ConversationTopicId,
  type ConversationTurnCallRefusal,
  type ConversationTurnDecision,
  type ConversationTurnEndReason,
  type ConversationTurnId,
  type ConversationTurnLimit,
  type ConversationTurnLimitSide,
  type ConversationTurnOrigin,
  type ConversationTurnPriorityClass,
  type ConversationTurnRequesterKind,
  type ConversationTurnState,
  DM_NOT_STARTED_REASON_VALUES,
  type DmTaskRefused,
  ENGAGEMENT_KIND_VALUES,
  type EngagementKind,
  type SessionId,
  SLACK_CHANNEL_NAME_MAX,
  type WebSessionId,
} from "@werft-ai/contracts";
import {
  REPOSITORY_PATH_CHARS,
  REPOSITORY_READ_KIND_VALUES,
  type RepositoryReadKind,
} from "@werft-ai/contracts/repository-reads";
import type {
  ConversationRoutineDraft,
  ConversationTaskDraft,
  ConversationTurnSurfaceSubject,
  StoredSourceSet,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  agentReleases,
  agents,
  memberships,
  memberTeams,
  sessions,
  slackInstallations,
  turns,
  workspaces,
} from "../schema.ts";
import { bytea, sqlList, storedReason } from "../schema-shared.ts";

// The conversation layer's scope objects. A channel holds one context every
// agent in it shares; an agent holds one main conversation per channel and
// one per person it talks to in DMs. Keys are these columns and their
// uniques; `channel:{W}:{T}:{C}`-style scope keys are derived, never stored.
// A conversation is found or made on its first input, not when the bot joins.
export const channelContexts = pgTable(
  "channel_contexts",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** Slack team id. */
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("channel_contexts_channel_uniq").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
    ),
    // Scope keys join these with ":"; contracts SLACK_SCOPE_SEGMENT_PATTERN.
    check(
      "channel_contexts_ids_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    kind: text().$type<ConversationKind>().notNull(),
    teamId: text("team_id"),
    channelId: text("channel_id"),
    /** A Werft user, not a Slack one. A DM's D… channel is not kept here. */
    personUserId: uuid("person_user_id"),
    /**
     * The team whose talk with the agent it is. It is open while that team
     * manages the agent, and kept as it was while another does.
     */
    managingTeamId: uuid("managing_team_id").references(() => memberTeams.id),
    /** `CONVERSATION_CHANNEL_STATE_VALUES`: archived or deleted, as Slack said. */
    channelState: text("channel_state")
      .$type<ConversationChannelState>()
      .notNull()
      .default("active"),
    /** The newest Slack time (µs) of the archive, unarchive or delete applied. */
    channelStateUs: bigint("channel_state_us", { mode: "number" }),
    /** The name of the last rename seen; null until a channel is renamed. */
    channelName: text("channel_name"),
    channelNameUs: bigint("channel_name_us", { mode: "number" }),
    /**
     * The last owner delete of the conversation's records: when, and who.
     * Null for who when it was carried out again after a restore from an
     * older backup: not known.
     */
    recordsDeletedAt: timestamp("records_deleted_at", { withTimezone: true }),
    recordsDeletedByUserId: uuid("records_deleted_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "conversations_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // Null in a DM row, so it holds for channel rows only.
    foreignKey({
      name: "conversations_channel_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelContexts.workspaceId,
        channelContexts.teamId,
        channelContexts.channelId,
      ],
    }),
    foreignKey({
      name: "conversations_person_fk",
      columns: [table.workspaceId, table.personUserId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    foreignKey({
      name: "conversations_records_deleted_by_fk",
      columns: [table.workspaceId, table.recordsDeletedByUserId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    check(
      "conversations_records_deleted_check",
      sql`${table.recordsDeletedByUserId} IS NULL OR ${table.recordsDeletedAt} IS NOT NULL`,
    ),
    // Nulls are distinct, so each unique holds only for its own kind.
    unique("conversations_channel_uniq").on(
      table.agentId,
      table.teamId,
      table.channelId,
    ),
    unique("conversations_dm_uniq").on(table.agentId, table.personUserId),
    uniqueIndex("conversations_team_uniq")
      .on(table.agentId, table.managingTeamId)
      .where(sql`${table.managingTeamId} IS NOT NULL`),
    // What conversation_topics references: its agent and kind, and for a
    // channel conversation its channel.
    unique("conversations_agent_kind_key").on(
      table.workspaceId,
      table.agentId,
      table.id,
      table.kind,
    ),
    unique("conversations_channel_key").on(
      table.id,
      table.teamId,
      table.channelId,
    ),
    check(
      "conversations_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(CONVERSATION_KIND_VALUES))})`,
    ),
    check(
      "conversations_channel_state_check",
      sql`${table.channelState} IN (${sql.raw(sqlList(CONVERSATION_CHANNEL_STATE_VALUES))}) AND (${table.kind} = 'channel' OR (${table.channelState} = 'active' AND ${table.channelStateUs} IS NULL AND ${table.channelName} IS NULL AND ${table.channelNameUs} IS NULL))`,
    ),
    check(
      "conversations_channel_name_check",
      sql`${table.channelName} IS NULL OR char_length(${table.channelName}) BETWEEN 1 AND ${sql.raw(String(SLACK_CHANNEL_NAME_MAX))}`,
    ),
    // A row is a channel's, a person's or a team's, and of one alone.
    check(
      "conversations_place_check",
      sql`(${table.kind} = 'channel' AND ${table.teamId} IS NOT NULL AND ${table.channelId} IS NOT NULL AND ${table.personUserId} IS NULL AND ${table.managingTeamId} IS NULL) OR (${table.kind} = 'dm' AND ${table.personUserId} IS NOT NULL AND ${table.teamId} IS NULL AND ${table.channelId} IS NULL AND ${table.managingTeamId} IS NULL) OR (${table.kind} = 'team' AND ${table.managingTeamId} IS NOT NULL AND ${table.personUserId} IS NULL AND ${table.teamId} IS NULL AND ${table.channelId} IS NULL)`,
    ),
  ],
);

// One top-level message and its thread is one topic. The id is the server's;
// the Slack thread is its alias, empty for a web topic until Slack places it.
// A channel topic's alias is in its conversation's channel; a DM topic's
// names the D… channel as Slack sent it.
export const conversationTopics = pgTable(
  "conversation_topics",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    /** The conversation's, held to it by the FK below. */
    conversationKind: text("conversation_kind")
      .$type<ConversationKind>()
      .notNull(),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
    slackThreadTs: text("slack_thread_ts"),
    // The alias's channel when the conversation is a channel's, else null:
    // the FK they feed holds a channel topic to its conversation's channel
    // and skips DM and web topics, as a FK skips a row with a null.
    channelTeamId: text("channel_team_id").generatedAlwaysAs(
      sql`CASE WHEN "conversation_kind" = 'channel' THEN "slack_team_id" END`,
    ),
    channelChannelId: text("channel_channel_id").generatedAlwaysAs(
      sql`CASE WHEN "conversation_kind" = 'channel' THEN "slack_channel_id" END`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Since when `!mute` keeps the agent's answers out of its thread; null: they go. */
    mutedAt: timestamp("muted_at", { withTimezone: true }),
    /**
     * The conversation's own continuing talk, which every message written
     * outside a thread is in. A conversation has one at a time; every other
     * topic is a thread. In Slack it is the DM itself: a team and a channel,
     * and no thread.
     */
    floor: boolean().notNull().default(false),
    /** When Slack last showed the talk to be in that channel. */
    slackPlacedAt: timestamp("slack_placed_at", { withTimezone: true }),
    /**
     * The session that is the work of a thread opened from the talk, in Slack
     * or not; the turn that opened it is the talk's. Null in any other topic.
     */
    sessionId: uuid("session_id").$type<SessionId>(),
    /** Until when one pass sums the talk up, so that no other does. */
    summaryHeldUntil: timestamp("summary_held_until", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("conversation_topics_floor_uniq")
      .on(table.conversationId)
      .where(sql`${table.floor}`),
    uniqueIndex("conversation_topics_session_uniq")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL`),
    foreignKey({
      name: "conversation_topics_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("set null"),
    check(
      "conversation_topics_floor_check",
      sql`(NOT ${table.floor} OR (${table.slackThreadTs} IS NULL AND ${table.sessionId} IS NULL)) AND (${table.slackPlacedAt} IS NOT NULL) = (${table.floor} AND ${table.slackChannelId} IS NOT NULL)`,
    ),
    foreignKey({
      name: "conversation_topics_conversation_fk",
      columns: [
        table.workspaceId,
        table.agentId,
        table.conversationId,
        table.conversationKind,
      ],
      foreignColumns: [
        conversations.workspaceId,
        conversations.agentId,
        conversations.id,
        conversations.kind,
      ],
    }),
    foreignKey({
      name: "conversation_topics_channel_fk",
      columns: [
        table.conversationId,
        table.channelTeamId,
        table.channelChannelId,
      ],
      foreignColumns: [
        conversations.id,
        conversations.teamId,
        conversations.channelId,
      ],
    }),
    // Unique per agent, as an input alias is: two agents in one thread each
    // have a topic of their own.
    unique("conversation_topics_slack_uniq").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.slackThreadTs,
    ),
    index("conversation_topics_conversation_idx").on(table.conversationId),
    // A NULL operand makes "~" NULL, which a CHECK passes; hence IS NOT NULL.
    check(
      "conversation_topics_slack_check",
      sql`(${table.slackTeamId} IS NULL AND ${table.slackChannelId} IS NULL AND ${table.slackThreadTs} IS NULL) OR (${table.slackTeamId} IS NOT NULL AND ${table.slackChannelId} IS NOT NULL AND (${table.floor} OR ${table.slackThreadTs} IS NOT NULL) AND ${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND (${table.slackThreadTs} IS NULL OR ${table.slackThreadTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'))`,
    ),
  ],
);

/**
 * One conversation turn: of a topic, for one requester, ending in at most one
 * decision. Holds no Slack message text; what it read is in `sources`, its
 * input by its input row's pointer (a web input's) or a direct source. A web
 * input's row holds that input's text, which no other row does. Its calls
 * (`conversation_calls`) and engagements point at it.
 */
export const conversationTurns = pgTable(
  "conversation_turns",
  {
    id: uuid().$type<ConversationTurnId>().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").$type<ConversationId>().notNull(),
    // A topic with a turn is not dropped as empty.
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    origin: text().$type<ConversationTurnOrigin>().notNull(),
    state: text().$type<ConversationTurnState>().notNull(),
    // As on conversation_inputs: the server's value, never one read off text.
    requesterKind: text("requester_kind").notNull(),
    requesterId: text("requester_id").notNull(),
    inputText: text("input_text"),
    decision: text().$type<ConversationTurnDecision>(),
    decisionReason: text("decision_reason"),
    answerText: text("answer_text"),
    // A reply's: it asks what the work cannot go on without, so its post calls
    // whoever asked. Null for any other.
    needsAnswer: boolean("needs_answer"),
    // Slack places and input ids (`StoredSourceSet`), never text.
    sources: jsonb().$type<StoredSourceSet>(),
    // `TalkTold` of a DM's turn as it was last handed out: places and ids,
    // never text. Null where that was not kept.
    told: jsonb().$type<{ sources: StoredSourceSet; notes: boolean }>(),
    // The Slack ts of the posts in the turn's text beside its requester's own,
    // each in its topic's channel: whose words it answers. Its sources grow as
    // it reads, these do not. Null where no post but the requester's is.
    inputPosts: text("input_posts").array(),
    // A woken turn's: the channels a search found posts in for the turn that
    // armed it. Never what a post said.
    foundBySearch: jsonb("found_by_search").$type<AnswerChannelsRead>(),
    // The memory folders whose files the turn was last handed. Null where that
    // was not kept: before the column, or the folders could not be read.
    memoryFolderIds: uuid("memory_folder_ids").array(),
    // A spawn_task decision's goal, end and repository: the model's reading
    // of the request, never the request; or a propose_task decision's, of
    // the task it proposes. Set with those decisions alone.
    taskDraft: jsonb("task_draft").$type<ConversationTaskDraft>(),
    // A propose_routine decision's routine, as the model read the request:
    // with that decision always, and with no other.
    routineDraft: jsonb("routine_draft").$type<ConversationRoutineDraft>(),
    // A mention turn's Slack decision subject as its message was judged,
    // which its new task is judged on again.
    slackSubject:
      jsonb("slack_subject").$type<ConversationTurnSurfaceSubject>(),
    // What became of a spawn_task decision's task, of a route_to_task
    // decision's hand-off, or of a propose_task or propose_routine
    // decision's proposal, once its effect ran.
    taskEffect: text("task_effect").$type<
      | ConversationTaskEffect
      | ConversationRouteEffect
      | ConversationProposalEffect
      | ConversationRoutineProposalEffect
    >(),
    // A spawn_task effect's failed tries, and when the first of them failed:
    // past a few, over a while, it is given up as `failed`.
    taskFailures: integer("task_failures").notNull().default(0),
    taskFailedAt: timestamp("task_failed_at", { withTimezone: true }),
    // Why a web turn's task did not open: its DM says so, where a mention's
    // thread is told.
    taskRefused: text("task_refused").$type<DmTaskRefused>(),
    // The open task a route_to_task decision named, as its tool checked it;
    // set with that decision alone, and checked again by its effect.
    routedSessionId: uuid("routed_session_id"),
    releaseId: text("release_id"),
    // The Slack installation the turn's messages came from, for the delete
    // that follows an app's removal; null for a web input's.
    slackInstallationId: uuid("slack_installation_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // The limit that ended a turn without a decision, and who held it there.
    limitReached: text("limit_reached").$type<ConversationTurnLimit>(),
    limitReachedBy: text("limit_reached_by").$type<ConversationTurnLimitSide>(),
    endReason: text("end_reason").$type<ConversationTurnEndReason>(),
    endDetail: text("end_detail"),
    // A mention's turn: when its Slack thread was set back from
    // "processing", or found a newer turn there that holds it.
    slackStatusResetAt: timestamp("slack_status_reset_at", {
      withTimezone: true,
    }),
    // A web input's turn: what it decided is still to be done. The database
    // sets it, whichever version writes the turn, and only a pass that does
    // all of it clears it: a turn an earlier version's pass marked ended is
    // found by it. Null for turns before the column.
    webEffectsDue: boolean("web_effects_due").default(true),
    // Who holds the turn's thread status: its writer from the write until
    // it is queued, then a Slack role pass setting it back. One that died
    // holding it is passed over once the claim runs out.
    slackStatusClaimedAt: timestamp("slack_status_claimed_at", {
      withTimezone: true,
    }),
    // When an emergency stop gave up what the turn decided to say or start,
    // and what it stopped: no pass does it from then on, turned on or not.
    givenUpAt: timestamp("given_up_at", { withTimezone: true }),
    givenUpBy: text("given_up_by").$type<"agent" | "workspace" | "channel">(),
    // When the turn-ending pass queued this unqueued web try again, once.
    requeuedAt: timestamp("requeued_at", { withTimezone: true }),
    // A mention's turn: the traceparent its Slack event's row carried, handed
    // on to the session turn its task or route writes. Null for other turns.
    traceContext: text("trace_context"),
  },
  (table) => [
    foreignKey({
      name: "conversation_turns_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // Of the same agent and workspace, which every write of a turn checks.
    foreignKey({
      name: "conversation_turns_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }),
    foreignKey({
      name: "conversation_turns_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }),
    foreignKey({
      name: "conversation_turns_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "conversation_turns_slack_installation_fk",
      columns: [table.slackInstallationId],
      foreignColumns: [slackInstallations.id],
    }),
    index("conversation_turns_conversation_idx").on(table.conversationId),
    // The agent's turn list, read backwards in its order, so a page reads
    // its own rows alone.
    index("conversation_turns_agent_page_idx")
      .on(table.agentId, table.createdAt, table.id)
      .where(sql`${table.origin} = 'm2'`),
    index("conversation_turns_topic_idx")
      .on(table.topicId)
      .where(sql`${table.topicId} IS NOT NULL`),
    // The Slack role's walk of the turns whose thread status is still due.
    index("conversation_turns_slack_status_due_idx")
      .on(table.createdAt)
      .where(
        sql`${table.slackStatusResetAt} IS NULL AND ${table.slackInstallationId} IS NOT NULL AND ${table.origin} = 'm2'`,
      ),
    // The same walk of a web input's turns, not ended yet: these alone.
    index("conversation_turns_web_status_due_idx")
      .on(table.createdAt)
      .where(
        sql`${table.slackStatusResetAt} IS NULL AND ${table.slackInstallationId} IS NULL AND ${table.origin} = 'm2' AND ${table.requesterKind} = 'user'`,
      ),
    // Those marked ended with something of them still to be done.
    index("conversation_turns_web_effects_due_idx")
      .on(table.createdAt)
      .where(
        sql`${table.webEffectsDue} AND ${table.slackStatusResetAt} IS NOT NULL AND ${table.slackInstallationId} IS NULL AND ${table.origin} = 'm2' AND ${table.requesterKind} = 'user'`,
      ),
    // Which turns a delete mark's place is in, as on turns.
    index("conversation_turns_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
    // The home timeline's window over a workspace's replies.
    index("conversation_turns_workspace_reply_idx")
      .on(table.workspaceId, table.endedAt)
      .where(sql`${table.decision} = 'reply'`),
    check(
      "conversation_turns_origin_check",
      sql`${table.origin} IN (${sql.raw(sqlList(CONVERSATION_TURN_ORIGIN_VALUES))})`,
    ),
    check(
      "conversation_turns_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(CONVERSATION_TURN_STATE_VALUES))})`,
    ),
    check(
      "conversation_turns_decision_check",
      sql`${table.decision} IN (${sql.raw(sqlList(CONVERSATION_TURN_DECISION_VALUES))})`,
    ),
    check(
      "conversation_turns_limit_check",
      sql`(${table.limitReached} IS NULL) = (${table.limitReachedBy} IS NULL) AND (${table.limitReached} IS NULL OR (${table.state} = 'no_decision' AND ${table.limitReached} IN (${sql.raw(sqlList(CONVERSATION_TURN_LIMIT_VALUES))}) AND ${table.limitReachedBy} IN (${sql.raw(sqlList(CONVERSATION_TURN_LIMIT_SIDE_VALUES))})))`,
    ),
    check(
      "conversation_turns_end_reason_check",
      sql`(${table.endReason} IS NULL OR (${table.state} = 'no_decision' AND ${table.endReason} IN (${sql.raw(sqlList(CONVERSATION_TURN_END_REASON_VALUES))}))) AND (${table.endDetail} IS NULL OR (${table.endReason} IS NOT NULL AND ${table.endDetail} ~ '^[a-z0-9_]{1,64}$'))`,
    ),
    // A web input's row is its text and nothing else; a runtime's turn has
    // no input text, a decision once decided, an answer only with one, and
    // an end once ended.
    check(
      "conversation_turns_shape_check",
      sql`CASE ${table.origin}
        WHEN 'web_input' THEN ${table.state} = 'received' AND ${table.inputText} IS NOT NULL AND ${table.requesterKind} = 'user' AND ${table.decision} IS NULL AND ${table.decisionReason} IS NULL AND ${table.answerText} IS NULL AND ${table.endedAt} IS NULL
        ELSE ${table.state} <> 'received' AND ${table.inputText} IS NULL
          AND (${table.decision} IS NOT NULL) = (${table.state} = 'decided')
          AND (${table.decisionReason} IS NULL OR ${table.decision} IS NOT NULL)
          AND (${table.answerText} IS NULL OR ${table.decision} IS NOT NULL)
          AND (${table.endedAt} IS NULL) = (${table.state} = 'running')
      END`,
    ),
    check(
      "conversation_turns_task_check",
      sql`(${table.taskDraft} IS NULL OR ${table.decision} IS NOT DISTINCT FROM 'spawn_task' OR ${table.decision} IS NOT DISTINCT FROM 'propose_task') AND (${table.routedSessionId} IS NULL OR ${table.decision} IS NOT DISTINCT FROM 'route_to_task') AND (${table.taskEffect} IS NULL OR (${table.decision} IS NOT DISTINCT FROM 'spawn_task' AND ${table.taskEffect} IN (${sql.raw(sqlList(CONVERSATION_TASK_EFFECT_VALUES))})) OR (${table.decision} IS NOT DISTINCT FROM 'route_to_task' AND ${table.taskEffect} IN (${sql.raw(sqlList(CONVERSATION_ROUTE_EFFECT_VALUES))}) AND (${table.taskEffect} <> 'routed' OR ${table.routedSessionId} IS NOT NULL)) OR (${table.decision} IS NOT DISTINCT FROM 'propose_task' AND ${table.taskEffect} IN (${sql.raw(sqlList(CONVERSATION_PROPOSAL_EFFECT_VALUES))})) OR (${table.decision} IS NOT DISTINCT FROM 'propose_routine' AND ${table.taskEffect} IN (${sql.raw(sqlList(CONVERSATION_ROUTINE_PROPOSAL_EFFECT_VALUES))})))`,
    ),
    check(
      "conversation_turns_routine_check",
      sql`(${table.routineDraft} IS NOT NULL) = (${table.decision} IS NOT DISTINCT FROM 'propose_routine')`,
    ),
    check(
      "conversation_turns_text_check",
      sql`(${table.decisionReason} IS NULL OR char_length(${table.decisionReason}) BETWEEN 1 AND ${sql.raw(String(CONVERSATION_TURN_REASON_MAX))}) AND (${table.answerText} IS NULL OR char_length(${table.answerText}) <= ${sql.raw(String(CONVERSATION_TURN_TEXT_MAX))})`,
    ),
  ],
);

/**
 * A Slack thread of mention turns whose status is to be set again from what
 * its turns say: "processing" while one of them is still due, `active`
 * otherwise. Left when a newer turn's "processing" may have been overtaken by
 * an older one's `active`, and by a delete of the conversation's records,
 * which takes the turns away; it names the thread itself, so it outlives
 * them. Gone once Slack took the status it read; `rev` counts each time it
 * was left again, so a send read before that leaves it for the next pass.
 */
export const mentionThreadStatuses = pgTable(
  "mention_thread_statuses",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    slackInstallationId: uuid("slack_installation_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    rev: integer().notNull().default(1),
    // The pass sending it; one that died holding it is passed over once the
    // claim runs out.
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "mention_thread_statuses_pkey",
      columns: [table.agentId, table.teamId, table.channelId, table.threadTs],
    }),
    foreignKey({
      name: "mention_thread_statuses_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mention_thread_statuses_slack_installation_fk",
      columns: [table.slackInstallationId],
      foreignColumns: [slackInstallations.id],
    }).onDelete("cascade"),
  ],
);

/**
 * A running conversation turn's permit: the token its runtime sends with
 * every provider request, and what each request may use. It reserves
 * nothing itself; each request the proxy is granted on it is a call of its
 * own in conversation_calls, reserved on the account its root chooses.
 * Holds no secret, only the token's hash.
 */
export const conversationTurnPermits = pgTable(
  "conversation_turn_permits",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().primaryKey(),
    tokenHash: bytea("token_hash").notNull(),
    // The turn's root, as its calls are held to the agent's budget, and the
    // person when there is one (a personal key's maker for a key).
    rootKind: text("root_kind").$type<BudgetRootKind>().notNull(),
    requesterUserId: uuid("requester_user_id"),
    // What each call may use.
    connectionId: text("connection_id").notNull(),
    path: text().notNull(),
    model: text().notNull(),
    maxTokens: integer("max_tokens").notNull(),
    maxRequestBytes: integer("max_request_bytes").notNull(),
    // Every call's key; its attempt is the call's number in the turn.
    callKey: text("call_key").$type<ConversationCallKey>().notNull(),
    calls: integer().notNull().default(0),
    // Read tool calls (the refused one too), thread reads (a 429 sets them to
    // the limit) and the names of the tools it used; null on an older permit.
    toolCalls: integer("tool_calls").notNull().default(0),
    threadReads: integer("thread_reads").notNull().default(0),
    readTools: text("read_tools").array().default(sql`'{}'::text[]`),
    // One of its tools read what only an internal channel's turn is given.
    readInternal: boolean("read_internal").notNull().default(false),
    // When GitHub refused one of its repository reads for its rate limit:
    // GitHub is not asked again in the turn. Null: not refused so.
    repositoryReadsClosedAt: timestamp("repository_reads_closed_at", {
      withTimezone: true,
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // The last call it was refused, and why: what the turn ended on.
    refusal: text().$type<ConversationTurnCallRefusal>(),
    // Beside a budget refusal, what refused it. An older image leaves it
    // null, and a refusal of another kind clears it: null reads as budget.
    refusedBy: text("refused_by").$type<ConversationCallRefusedBy>(),
    // Beside a refusal of the account's limit, whether the month's tokens of
    // unknown price refused it too. An older image leaves it null: not too.
    unknownPriceToo: boolean("unknown_price_too"),
    // Beside a refusal of the account's limit, the call's reserved cost when
    // only that reserve took the account over its line, not what it spent.
    // Null: it spent to the line, it bills nothing, or an older image wrote it.
    refusedReserveCostUsd: numeric("refused_reserve_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }),
    // Beside that cost, what was left of the budget. Null as the cost is.
    refusedBudgetLeftUsd: numeric("refused_budget_left_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }),
    // Beside a refusal of the account's limit, whether other calls held what
    // it needed. Set while its call waits for them too, and cleared when it
    // goes. Null: no, or an older image wrote it.
    refusedBudgetHeld: boolean("refused_budget_held"),
    // Its call waits for that budget now, holding one of the runtime's seats
    // (budget-waits.ts). Null: no, or an older image wrote it.
    budgetWaiting: boolean("budget_waiting"),
    // Left waiting in its provider's line or on a 429: ended so, it was no try.
    waitedOnProvider: boolean("waited_on_provider").notNull().default(false),
    // A call of it was larger than all its provider gives: it ends on that.
    callTooLarge: boolean("call_too_large").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("conversation_turn_permits_token_uniq").on(table.tokenHash),
    foreignKey({
      name: "conversation_turn_permits_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    check(
      "conversation_turn_permits_root_kind_check",
      sql`${table.rootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "conversation_turn_permits_limits_check",
      sql`${table.maxTokens} >= 1 AND ${table.maxRequestBytes} >= 1 AND ${table.calls} >= 0 AND ${table.callKey} ~ '^[A-Za-z0-9_-]{1,128}:m2$'`,
    ),
    check(
      "conversation_turn_permits_tool_counts_check",
      sql`${table.toolCalls} >= 0 AND ${table.threadReads} >= 0`,
    ),
    check(
      "conversation_turn_permits_refusal_check",
      sql`${table.refusal} IN (${sql.raw(sqlList(CONVERSATION_TURN_CALL_REFUSAL_VALUES))})`,
    ),
    check(
      "conversation_turn_permits_refused_by_check",
      sql`${table.refusedBy} IN (${sql.raw(sqlList(CONVERSATION_CALL_REFUSED_BY_VALUES))})`,
    ),
  ],
);

/**
 * The task sessions a conversation turn opened, so a session's cost can be
 * read with the cost of the turn that opened it. Written with the turn's
 * `opened` effect, in its transaction. A session is opened by one turn at
 * most; a turn may open more. Goes with either side: a purged session or a
 * deleted turn leaves nothing to tie.
 */
export const conversationTurnSessions = pgTable(
  "conversation_turn_sessions",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().notNull(),
    sessionId: uuid("session_id").$type<SessionId>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.turnId, table.sessionId] }),
    uniqueIndex("conversation_turn_sessions_session_uniq").on(table.sessionId),
    foreignKey({
      name: "conversation_turn_sessions_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_turn_sessions_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
  ],
);

/**
 * The conversation turns waiting for a runtime and held by one, for every API
 * process alike. A row is one attempt at one input: `queued` until a runtime
 * leases it, `leased` until its report or its lease's end, then `ended`,
 * never handed out again. While queued it holds the turn sealed (its permit
 * token and its context), under a key derived for this use alone; the lease
 * clears it. Ten minutes after its end a row is `forgotten`: how it ended
 * is dropped, and the row stays so that input's attempt is not queued
 * again, with its lease's end for a turn queued behind it. The input id is the turn's own and need not be a
 * conversation_inputs row: an operator's input is in none.
 */
export const conversationTurnQueue = pgTable(
  "conversation_turn_queue",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().primaryKey(),
    inputId: uuid("input_id").$type<ConversationInputId>().notNull(),
    attempt: integer().notNull(),
    topicId: uuid("topic_id").$type<ConversationTopicId>().notNull(),
    // The order turns were queued in, oldest first.
    seq: bigserial({ mode: "number" }).notNull(),
    state: text()
      .$type<"queued" | "leased" | "ended" | "forgotten">()
      .notNull(),
    takeBy: timestamp("take_by", { withTimezone: true }).notNull(),
    // How long it may wait from its topic's last turn's end.
    takeMs: integer("take_ms").notNull(),
    usableUntil: timestamp("usable_until", { withTimezone: true }),
    // Who waits on the turn and who it is for, read where a turn is picked
    // without opening it; null on a row queued before they were kept.
    priorityClass:
      text("priority_class").$type<ConversationTurnPriorityClass>(),
    requesterKind:
      text("requester_kind").$type<ConversationTurnRequesterKind>(),
    requesterId: text("requester_id"),
    turnNonce: bytea("turn_nonce"),
    turnCiphertext: bytea("turn_ciphertext"),
    // What a person's Slack call lets the turn search with, sealed under a
    // key of its own (`searchPasses`); never part of the turn a runtime is
    // handed, and cleared as the turn ends.
    searchPass: text("search_pass"),
    // Its sealed input, and only that, kept while a task's effect or a next
    // try may need it, until this passes; a try given up unanswered keeps it
    // days, from input_unanswered_at.
    inputKeptUntil: timestamp("input_kept_until", { withTimezone: true }),
    inputUnansweredAt: timestamp("input_unanswered_at", { withTimezone: true }),
    leaseId: uuid("lease_id"),
    runtimeId: uuid("runtime_id"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    // The end the lease was given, kept here once lease_expires_at is another:
    // from its runtime's first beat on, which it then follows, or from the
    // start for a lease cut short until that beat; null while it is that end.
    leaseEndsBy: timestamp("lease_ends_by", { withTimezone: true }),
    // How it ended: the holder's result, or not_taken / lease_expired.
    outcome: jsonb(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // The runtime token the lease was taken under, kept past its end as the
    // lease's ids are; null on a lease an older API took, or one taken by a
    // caller that named none.
    runtimeTokenId: uuid("runtime_token_id"),
  },
  (table) => [
    foreignKey({
      name: "conversation_turn_queue_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    unique("conversation_turn_queue_attempt_uniq").on(
      table.inputId,
      table.attempt,
    ),
    // The rows a lease looks at.
    index("conversation_turn_queue_open_idx")
      .on(table.seq)
      .where(sql`${table.state} IN ('queued', 'leased')`),
    // When each topic's last turn out ended.
    index("conversation_turn_queue_topic_idx").on(table.topicId, table.endedAt),
    // The ended turns a sweep forgets: the few not forgotten yet.
    index("conversation_turn_queue_ended_idx")
      .on(table.endedAt)
      .where(sql`${table.state} = 'ended'`),
    // The kept requests a sweep lets go at their deadline: the few kept now.
    index("conversation_turn_queue_kept_idx")
      .on(table.inputKeptUntil)
      .where(sql`${table.inputKeptUntil} IS NOT NULL`),
    check(
      "conversation_turn_queue_state_check",
      sql`${table.attempt} >= 1 AND ${table.takeMs} >= 0 AND CASE ${table.state}
        WHEN 'queued' THEN ${table.turnNonce} IS NOT NULL AND ${table.turnCiphertext} IS NOT NULL AND ${table.leaseId} IS NULL AND ${table.runtimeId} IS NULL AND ${table.leaseExpiresAt} IS NULL AND ${table.outcome} IS NULL AND ${table.endedAt} IS NULL
        WHEN 'leased' THEN (${table.turnNonce} IS NULL) = (${table.turnCiphertext} IS NULL) AND (${table.turnNonce} IS NULL OR ${table.inputKeptUntil} IS NOT NULL) AND ${table.leaseId} IS NOT NULL AND ${table.runtimeId} IS NOT NULL AND ${table.leaseExpiresAt} IS NOT NULL AND ${table.outcome} IS NULL AND ${table.endedAt} IS NULL
        WHEN 'ended' THEN (${table.turnNonce} IS NULL) = (${table.turnCiphertext} IS NULL) AND (${table.turnNonce} IS NULL OR ${table.inputKeptUntil} IS NOT NULL) AND (${table.leaseId} IS NULL) = (${table.runtimeId} IS NULL) AND (${table.leaseId} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND ${table.outcome} IS NOT NULL AND ${table.endedAt} IS NOT NULL
        WHEN 'forgotten' THEN (${table.turnNonce} IS NULL) = (${table.turnCiphertext} IS NULL) AND (${table.turnNonce} IS NULL OR ${table.inputKeptUntil} IS NOT NULL) AND (${table.leaseId} IS NULL) = (${table.runtimeId} IS NULL) AND (${table.leaseId} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND ${table.outcome} IS NULL AND ${table.endedAt} IS NOT NULL
        ELSE false
      END`,
    ),
    check(
      "conversation_turn_queue_priority_check",
      sql`(${table.priorityClass} IS NULL) = (${table.requesterKind} IS NULL) AND (${table.requesterKind} IS NULL) = (${table.requesterId} IS NULL) AND (${table.priorityClass} IS NULL OR ${table.priorityClass} IN (${sql.raw(sqlList(CONVERSATION_TURN_PRIORITY_CLASS_VALUES))}))`,
    ),
  ],
);

/**
 * One input an agent took into a topic, numbered in the order the server took
 * it. The Slack (team, channel, ts) is an alias, not the input's id. Holds no
 * message text.
 */
export const conversationInputs = pgTable(
  "conversation_inputs",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    // Of the same agent and workspace, which the receipt's insert checks.
    topicId: uuid("topic_id")
      .notNull()
      .references(() => conversationTopics.id),
    /** From 1 within the topic, in the order of receipt, never Slack's ts. */
    seq: integer().notNull(),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
    slackTs: text("slack_ts"),
    // As on turns: `user` names a Werft user, `slack_bot` a Slack bot user.
    requesterKind: text("requester_kind").notNull(),
    requesterId: text("requester_id").notNull(),
    /**
     * The turn the input became. A web input is taken before it has one;
     * a Slack input always names one.
     */
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    /** Set on a web input only: the client's key for its retries. */
    clientMessageId: text("client_message_id"),
    /**
     * A buffered Slack message's text, held until `buffer_expires_at`, or a
     * web input's: a copy of its turn row's, kept while an image before
     * 0345 may still read it here.
     */
    body: text(),
    /** When a buffered `body` became an edit's text; null: never edited. */
    bodyEditedAt: timestamp("body_edited_at", { withTimezone: true }),
    /**
     * A web input's turn row, which holds its text. Written with the input
     * from 0345; an older one may have none.
     */
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
    // A web input's text's SHA-256, which a retry of its key is compared on.
    bodySha256: bytea("body_sha256"),
    slackMirror: text("slack_mirror").$type<ConversationInputSlackMirror>(),
    // Why a web input's latest turn start refused it; null: none was kept.
    notStartedReason: text("not_started_reason"),
    /** As on turns, of a web input. */
    timeZone: text("time_zone"),
    /**
     * The sign-in a web input was written in; null on one from before this was
     * kept. No foreign key: the input outlives the sign-in's row.
     */
    webSessionId: uuid("web_session_id").$type<WebSessionId>(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * Set on a buffered (unmentioned) Slack message only, with no turn: a reply
     * held for its judgment goes at this time, an overheard one once read.
     */
    bufferExpiresAt: timestamp("buffer_expires_at", { withTimezone: true }),
    /**
     * A buffered message's batch while one judges it, is past the channel's
     * cap with it, or has judged it. Null: not yet in a batch.
     */
    judgmentBatchId: uuid("judgment_batch_id").references(
      () => judgmentBatches.id,
      { onDelete: "set null" },
    ),
  },
  (table) => [
    unique("conversation_inputs_seq_uniq").on(table.topicId, table.seq),
    check(
      "conversation_inputs_judgment_batch_check",
      sql`${table.judgmentBatchId} IS NULL OR ${table.bufferExpiresAt} IS NOT NULL`,
    ),
    index("conversation_inputs_judgment_batch_idx")
      .on(table.judgmentBatchId)
      .where(sql`${table.judgmentBatchId} IS NOT NULL`),
    uniqueIndex("conversation_inputs_client_message_uniq")
      .on(
        table.agentId,
        table.requesterKind,
        table.requesterId,
        table.clientMessageId,
      )
      .where(sql`${table.clientMessageId} IS NOT NULL`),
    // A Slack input has a turn and no web fields; a web input is a user's,
    // with its text, and from 0345 its turn row and the text's hash, and
    // whether Slack is to mirror it; a buffered Slack
    // message has its text, its poster and its end, and no turn. A NULL
    // operand makes "IN" NULL, which a CHECK passes; hence IS NOT NULL.
    check(
      "conversation_inputs_origin_check",
      sql`(${table.clientMessageId} IS NULL AND ${table.body} IS NULL AND ${table.slackMirror} IS NULL AND ${table.turnId} IS NOT NULL AND ${table.bufferExpiresAt} IS NULL AND ${table.conversationTurnId} IS NULL AND ${table.bodySha256} IS NULL) OR (${table.clientMessageId} IS NOT NULL AND ${table.clientMessageId} ~ '^[A-Za-z0-9_-]{1,128}$' AND ${table.requesterKind} = 'user' AND ${table.slackMirror} IS NOT NULL AND ${table.slackMirror} IN (${sql.raw(sqlList(CONVERSATION_INPUT_SLACK_MIRROR_VALUES))}) AND ${table.bufferExpiresAt} IS NULL AND ((${table.body} IS NOT NULL AND ${table.conversationTurnId} IS NULL AND ${table.bodySha256} IS NULL) OR (${table.conversationTurnId} IS NOT NULL AND ${table.bodySha256} IS NOT NULL AND octet_length(${table.bodySha256}) = 32))) OR (${table.bufferExpiresAt} IS NOT NULL AND ${table.clientMessageId} IS NULL AND ${table.slackMirror} IS NULL AND ${table.turnId} IS NULL AND ${table.body} IS NOT NULL AND ${table.slackTs} IS NOT NULL AND ${table.requesterKind} = 'slack_user' AND ${table.conversationTurnId} IS NULL AND ${table.bodySha256} IS NULL)`,
    ),
    check(
      "conversation_inputs_not_started_reason_check",
      sql`${table.notStartedReason} IS NULL OR (${table.clientMessageId} IS NOT NULL AND ${table.notStartedReason} IN (${sql.raw(sqlList(DM_NOT_STARTED_REASON_VALUES.filter((reason) => reason !== "can_start").map(storedReason)))}))`,
    ),
    foreignKey({
      name: "conversation_inputs_conversation_turn_fk",
      columns: [table.conversationTurnId],
      foreignColumns: [conversationTurns.id],
    }),
    index("conversation_inputs_conversation_turn_idx")
      .on(table.conversationTurnId)
      .where(sql`${table.conversationTurnId} IS NOT NULL`),
    // The web inputs still owed their Slack mirror, which the outbox walks.
    index("conversation_inputs_mirror_due_idx")
      .on(table.receivedAt)
      .where(
        sql`${table.slackMirror} = 'pending' AND ${table.slackTs} IS NULL`,
      ),
    // The buffer's expiry pass walks this.
    index("conversation_inputs_buffer_expiry_idx")
      .on(table.bufferExpiresAt)
      .where(sql`${table.bufferExpiresAt} IS NOT NULL`),
    // Unique per agent: two agents in one channel each take the message.
    unique("conversation_inputs_slack_uniq").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.slackTs,
    ),
    // For the delete marks, which name a message by workspace, not agent.
    index("conversation_inputs_slack_message_idx").on(
      table.workspaceId,
      table.slackTeamId,
      table.slackChannelId,
      table.slackTs,
    ),
    check("conversation_inputs_seq_check", sql`${table.seq} > 0`),
    check(
      "conversation_inputs_slack_check",
      sql`(${table.slackTeamId} IS NULL AND ${table.slackChannelId} IS NULL AND ${table.slackTs} IS NULL) OR (${table.slackTeamId} IS NOT NULL AND ${table.slackChannelId} IS NOT NULL AND ${table.slackTs} IS NOT NULL AND ${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$')`,
    ),
  ],
);

/**
 * How many held messages an agent lost in one Slack channel to the judgment
 * buffer's limit, oldest first, for the shadow records the limit is set by.
 * No message, text or poster: the count and when it last grew.
 */
export const judgmentBufferOverflows = pgTable(
  "judgment_buffer_overflows",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    droppedCount: bigint("dropped_count", { mode: "number" }).notNull(),
    lastDroppedAt: timestamp("last_dropped_at", {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "judgment_buffer_overflows_pk",
      columns: [table.agentId, table.slackTeamId, table.slackChannelId],
    }),
    foreignKey({
      name: "judgment_buffer_overflows_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "judgment_buffer_overflows_count_check",
      sql`${table.droppedCount} > 0`,
    ),
    check(
      "judgment_buffer_overflows_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

/**
 * One batch of an agent's buffered messages in one Slack channel, closed for
 * M1's judgment. No text: the messages point at it. Kept past the cap's
 * window, then removed.
 */
export const judgmentBatches = pgTable(
  "judgment_batches",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    releaseId: text("release_id").notNull(),
    /** `judging`, `judged`, `failed` or `rate_limited` (past the cap). */
    state: text().notNull(),
    /** Set when judged: whether it called the model (a catch-up's: false). */
    modelCalled: boolean("model_called"),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    waitingUntil: timestamp("waiting_until", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "judgment_batches_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "judgment_batches_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "judgment_batches_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    check(
      "judgment_batches_state_check",
      sql`${table.state} IN ('judging', 'judged', 'failed', 'rate_limited') AND (${table.state} = 'judging') = (${table.endedAt} IS NULL) AND (${table.state} = 'judged') = (${table.modelCalled} IS NOT NULL)`,
    ),
    check(
      "judgment_batches_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
    // One judging batch per agent and channel, whichever replica closes it.
    uniqueIndex("judgment_batches_judging_uniq")
      .on(table.agentId, table.slackTeamId, table.slackChannelId)
      .where(sql`${table.state} = 'judging'`),
    // The cap's window.
    index("judgment_batches_channel_idx").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.closedAt,
    ),
    index("judgment_batches_closed_idx").on(table.closedAt),
    index("judgment_batches_conversation_idx").on(table.conversationId),
  ],
);

/** Per agent and Slack channel: what went unjudged or unrun, by why. */
export const judgmentChannelTallies = pgTable(
  "judgment_channel_tallies",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    rateLimitedCount: bigint("rate_limited_count", { mode: "number" })
      .notNull()
      .default(0),
    unjudgedCount: bigint("unjudged_count", { mode: "number" })
      .notNull()
      .default(0),
    staleCount: bigint("stale_count", { mode: "number" }).notNull().default(0),
    crowded: bigint("crowded_count", { mode: "number" }).notNull().default(0),
    /** Removed unread as the agent stopped listening to the channel. */
    unlistenedCount: bigint("unlistened_count", { mode: "number" })
      .notNull()
      .default(0),
    /** Judgment and summary answers not in the shape asked for, each call. */
    malformedCount: bigint("malformed_count", { mode: "number" })
      .notNull()
      .default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "judgment_channel_tallies_pk",
      columns: [table.agentId, table.slackTeamId, table.slackChannelId],
    }),
    foreignKey({
      name: "judgment_channel_tallies_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "judgment_channel_tallies_count_check",
      sql`${table.rateLimitedCount} >= 0 AND ${table.unjudgedCount} >= 0`,
    ),
    check(
      "judgment_channel_tallies_unlistened_check",
      sql`${table.unlistenedCount} >= 0`,
    ),
    check(
      "judgment_channel_tallies_malformed_check",
      sql`${table.malformedCount} >= 0`,
    ),
    check(
      "judgment_channel_tallies_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

/**
 * That an agent took part in a Slack message: no text, no thread, no link.
 * The thread is held once, by the session's link or the conversation turn the
 * row points at, exactly one of the two.
 */
export const conversationEngagements = pgTable(
  "conversation_engagements",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    kind: text().$type<EngagementKind>().notNull(),
    sessionId: uuid("session_id").references(() => sessions.id),
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // One row per agent and message, so taking a message again adds none.
    primaryKey({
      columns: [table.agentId, table.teamId, table.channelId, table.ts],
    }),
    foreignKey({
      name: "conversation_engagements_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // For the delete marks, which name a message by workspace, not agent.
    index("conversation_engagements_message_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    // The engaged-thread lookup comes from the session's link.
    index("conversation_engagements_session_idx").on(table.sessionId),
    foreignKey({
      name: "conversation_engagements_conversation_turn_fk",
      columns: [table.conversationTurnId],
      foreignColumns: [conversationTurns.id],
    }),
    index("conversation_engagements_conversation_turn_idx")
      .on(table.conversationTurnId)
      .where(sql`${table.conversationTurnId} IS NOT NULL`),
    check(
      "conversation_engagements_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(ENGAGEMENT_KIND_VALUES))})`,
    ),
    check(
      "conversation_engagements_target_check",
      sql`num_nonnulls(${table.sessionId}, ${table.conversationTurnId}) = 1`,
    ),
    check(
      "conversation_engagements_slack_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.ts} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
  ],
);

/**
 * A place in a repository an agent's own turn read, as the server saw it:
 * never what was read, nor a summary of it. One row a place, the first read
 * of it; two line windows of one file at one commit are one place. Goes with
 * its turn.
 */
export const conversationTurnRepositoryReads = pgTable(
  "conversation_turn_repository_reads",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().notNull(),
    // The catalog id, as a task draft's repository names it.
    repository: text().notNull(),
    kind: text().$type<RepositoryReadKind>().notNull(),
    path: text(),
    number: bigint({ mode: "number" }),
    commitSha: text("commit_sha"),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "conversation_turn_repository_reads_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    unique("conversation_turn_repository_reads_place_key")
      .on(
        table.turnId,
        table.repository,
        table.kind,
        table.path,
        table.number,
        table.commitSha,
      )
      .nullsNotDistinct(),
    check(
      "conversation_turn_repository_reads_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(REPOSITORY_READ_KIND_VALUES))})`,
    ),
    check(
      "conversation_turn_repository_reads_place_check",
      sql`char_length(${table.repository}) BETWEEN 1 AND 128
        AND (${table.path} IS NULL OR char_length(${table.path}) <= ${sql.raw(String(REPOSITORY_PATH_CHARS))})
        AND (${table.number} IS NULL OR ${table.number} > 0)
        AND (${table.commitSha} IS NULL OR ${table.commitSha} ~ '^[0-9a-f]{40}$')`,
    ),
    // As repositoryReadLocationSchema has each kind.
    check(
      "conversation_turn_repository_reads_shape_check",
      sql`CASE ${table.kind}
        WHEN 'tree' THEN ${table.path} IS NOT NULL AND ${table.number} IS NULL AND ${table.commitSha} IS NOT NULL
        WHEN 'file' THEN ${table.path} IS NOT NULL AND ${table.path} <> '' AND ${table.number} IS NULL AND ${table.commitSha} IS NOT NULL
        WHEN 'pull_request' THEN ${table.path} IS DISTINCT FROM '' AND ${table.number} IS NOT NULL AND ${table.commitSha} IS NULL
        WHEN 'ci_status' THEN ${table.path} IS NULL AND num_nonnulls(${table.number}, ${table.commitSha}) = 1
        ELSE ${table.path} IS NULL AND ${table.number} IS NOT NULL AND ${table.commitSha} IS NULL
      END`,
    ),
  ],
);

/**
 * What a turn read of its chat's other channels: which, how, from when to
 * when and how many posts, or why not. Never what a post said, who wrote it
 * or where it is. A channel is null when the refusal may not say which.
 * Goes with its turn.
 */
export const conversationTurnChannelReads = pgTable(
  "conversation_turn_channel_reads",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().notNull(),
    teamId: text("team_id"),
    channelId: text("channel_id"),
    /** As Slack named it when it was read. */
    channelName: text("channel_name"),
    method: text().$type<ChannelReadMethod>().notNull(),
    since: timestamp({ withTimezone: true }),
    until: timestamp({ withTimezone: true }),
    posts: integer().notNull(),
    refused: text().$type<ChannelReadRefusal>(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "conversation_turn_channel_reads_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    unique("conversation_turn_channel_reads_channel_key")
      .on(table.turnId, table.channelId, table.method, table.refused)
      .nullsNotDistinct(),
    check(
      "conversation_turn_channel_reads_method_check",
      sql`${table.method} IN (${sql.raw(sqlList(CHANNEL_READ_METHOD_VALUES))})`,
    ),
    check(
      "conversation_turn_channel_reads_refused_check",
      sql`${table.refused} IN (${sql.raw(sqlList(CHANNEL_READ_REFUSAL_VALUES))})`,
    ),
    // One read names its channel; one refused without saying which has none.
    check(
      "conversation_turn_channel_reads_channel_check",
      sql`(${table.teamId} IS NULL) = (${table.channelId} IS NULL)
        AND (${table.channelId} IS NOT NULL OR (${table.refused} IS NOT NULL AND ${table.channelName} IS NULL))
        AND (${table.channelId} IS NULL OR ${table.refused} IS NULL OR ${table.refused} NOT IN ('not_found', 'private_elsewhere'))
        AND (${table.channelName} IS NULL OR char_length(${table.channelName}) BETWEEN 1 AND ${sql.raw(String(SLACK_CHANNEL_NAME_MAX))})`,
    ),
    check(
      "conversation_turn_channel_reads_period_check",
      sql`(${table.since} IS NULL) = (${table.until} IS NULL) AND ${table.posts} >= 0`,
    ),
  ],
);

// One channel's summary, shared by every agent in the channel. `version`
// goes one up on every change: a line added, folded or reverted, or one
// removed because its source message was deleted or edited. Version 0 is
// the empty summary a channel starts at. A fold claims the summary until
// `fold_claimed_until` and releases it when done; while a claim stands no
// other fold takes it, and a fold that never releases lets the next one in
// once that time passes. `fold_tried_at` is when
// the last one started, spacing them out whatever became of it.
export const channelSummaries = pgTable(
  "channel_summaries",
  {
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    version: bigint({ mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    foldClaimedUntil: timestamp("fold_claimed_until", { withTimezone: true }),
    foldTriedAt: timestamp("fold_tried_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.teamId, table.channelId],
    }),
    foreignKey({
      name: "channel_summaries_channel_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelContexts.workspaceId,
        channelContexts.teamId,
        channelContexts.channelId,
      ],
    }),
    check("channel_summaries_version_check", sql`${table.version} >= 0`),
  ],
);

// When each version of a channel summary was made. A version current at any
// time in the last 7 days is kept; the reconciler removes older ones, their
// rows here and the lines no kept version holds. A revert needs its row.
export const channelSummaryVersions = pgTable(
  "channel_summary_versions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    version: bigint({ mode: "number" }).notNull(),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.teamId,
        table.channelId,
        table.version,
      ],
    }),
    foreignKey({
      name: "channel_summary_versions_summary_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelSummaries.workspaceId,
        channelSummaries.teamId,
        channelSummaries.channelId,
      ],
    }).onDelete("cascade"),
    index("channel_summary_versions_made_idx").on(table.madeAt),
  ],
);

// A line of a channel summary: the agent's own words, never a message's
// text. It is in every version from `from_version` up to, not including,
// `to_version` (null: the current one too). A revert brings a line back as
// a copy, so a row's versions are one run; a copy keeps its original's
// origin_id (a new line's is its own id), by which a revert knows a line it
// would bring back is there already.
export const channelSummaryLines = pgTable(
  "channel_summary_lines",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    originId: uuid("origin_id").notNull(),
    text: text().notNull(),
    writtenByAgentId: uuid("written_by_agent_id").notNull(),
    writtenAt: timestamp("written_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Orders lines written at the same time. A copy keeps its original's
    // written_at and ordinal, so a revert keeps the lines' order.
    ordinal: bigint({ mode: "number" }).generatedByDefaultAsIdentity(),
    fromVersion: bigint("from_version", { mode: "number" }).notNull(),
    toVersion: bigint("to_version", { mode: "number" }),
    // Whether the judgment that wrote it was given nothing that was not
    // posted. An image that does not know the column writes false.
    postsOnly: boolean("posts_only").notNull().default(false),
  },
  (table) => [
    foreignKey({
      name: "channel_summary_lines_summary_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelSummaries.workspaceId,
        channelSummaries.teamId,
        channelSummaries.channelId,
      ],
    }),
    foreignKey({
      name: "channel_summary_lines_agent_fk",
      columns: [table.workspaceId, table.writtenByAgentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    index("channel_summary_lines_summary_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.fromVersion,
    ),
    check(
      "channel_summary_lines_text_check",
      sql`char_length(${table.text}) BETWEEN 1 AND ${sql.raw(String(CHANNEL_SUMMARY_LINE_TEXT_MAX))}`,
    ),
    check(
      "channel_summary_lines_versions_check",
      sql`${table.fromVersion} >= 1 AND (${table.toVersion} IS NULL OR ${table.toVersion} > ${table.fromVersion})`,
    ),
  ],
);

// The Slack messages a summary line came from, and who said each, as the server
// read them off the input rows, else as an earlier line of the channel kept
// them, else with an unknown speaker. No foreign key to the input: an input row
// may go before the line does. A delete mark of the message removes the line,
// and so does an edit mark newer than the text it read.
export const channelSummaryLineSources = pgTable(
  "channel_summary_line_sources",
  {
    lineId: uuid("line_id")
      .notNull()
      .references(() => channelSummaryLines.id, { onDelete: "cascade" }),
    inputId: uuid("input_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    // The thread the message is in; null when it was not known.
    threadTs: text("thread_ts"),
    // As on conversation_inputs: requester_kind and requester_id.
    speakerKind: text("speaker_kind").notNull(),
    speakerId: text("speaker_id").notNull(),
    // When the text read was last edited; null: the message's ts. An edit
    // mark after it removes the line, one at or before it does not.
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.lineId, table.inputId] }),
    // For the delete and edit marks, which name a message by workspace.
    index("channel_summary_line_sources_message_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    check(
      "channel_summary_line_sources_slack_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.ts} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
  ],
);
