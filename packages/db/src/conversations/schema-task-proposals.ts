import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  LOOK_AROUND_IMPORTANCE_VALUES,
  LOOK_AROUND_TARGET_STATE_VALUES,
  type LookAroundImportance,
  type LookAroundTargetKey,
  type LookAroundTargetState,
  TASK_PROPOSAL_STATE_VALUES,
  TASK_PROPOSAL_WITHDRAWN_REASON_VALUES,
  type TaskProposalId,
  type TaskProposalSourceKind,
  type TaskProposalState,
  type TaskProposalWithdrawnReason,
} from "@werft-ai/contracts";
import type { ConversationTaskDraft } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, routineRuns, sessions } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";
import {
  conversations,
  conversationTopics,
  conversationTurns,
} from "./schema.ts";

/**
 * A task an agent proposed in a topic's Slack thread on its own, from one
 * message there, by one turn of its own. Leaves `open` once: `started` by a
 * person, `expired`, or `withdrawn`. Goes with its turn.
 */
export const taskProposals = pgTable(
  "task_proposals",
  {
    id: uuid().$type<TaskProposalId>().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    sourceKind: text("source_kind")
      .$type<TaskProposalSourceKind>()
      .notNull()
      .default("conversation"),
    // A conversation's proposal alone: its thread, turn and message.
    conversationId: uuid("conversation_id").$type<ConversationId>(),
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    turnId: uuid("turn_id").$type<ConversationTurnId>(),
    // Which of its turn's proposals this is: a thread proposal's turn makes
    // one (0), a channel introduction's makes up to three.
    seq: integer().notNull().default(0),
    sourceTs: text("source_ts"),
    // A look-around proposal alone: the run that made it, and its target.
    routineRunId: uuid("routine_run_id"),
    targetKey: text("target_key").$type<LookAroundTargetKey>(),
    // Its issue or pull request as the server read it when proposed; none
    // when it was not read, or the target is no issue or pull request.
    targetState: text("target_state").$type<LookAroundTargetState>(),
    // One mark of what others had changed of it by then at a time that is not
    // certain, "" for nothing: another mark later is a change since. Null
    // when it was not all read, and on a row from before the column.
    undatedChanges: text("undated_changes"),
    // When a later call of its routine's run last read its target again.
    targetCheckedAt: timestamp("target_checked_at", { withTimezone: true }),
    // How much it matters beside its run's others; none from an image
    // before the column, read as medium.
    importance: text().$type<LookAroundImportance>(),
    // The model's reading of what to do, never the thread's text.
    draft: jsonb().$type<ConversationTaskDraft>().notNull(),
    state: text().$type<TaskProposalState>().notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // The person who started it: its task's requester.
    startedByUserId: uuid("started_by_user_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    startedSessionId: uuid("started_session_id"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // Its turn's sources had more than a set lists: the refs below are the
    // first of them.
    sourcesOverflow: boolean("sources_overflow").notNull().default(false),
    // When a person first wrote in its thread after it opened and before it
    // expired, read off that post's ts; never who, nor what.
    firstReplyAt: timestamp("first_reply_at", { withTimezone: true }),
    // Opened by a release that writes `first_reply_at`; false on a row
    // opened before, whose replies went unrecorded.
    repliesRecorded: boolean("replies_recorded").notNull().default(false),
    // A withdrawn one's alone. One withdrawn before the column, or by an
    // older image, has none: it was withdrawn for a deleted source.
    withdrawnReason:
      text("withdrawn_reason").$type<TaskProposalWithdrawnReason>(),
    // The reply it was started with, in its thread: its place alone, read
    // again from Slack when its starter's next press opens the task.
    startReplyTs: text("start_reply_ts"),
    // A look-around one started from a card in its run's list: the post its
    // task works under, put up on its starter's press.
    startPostTs: text("start_post_ts"),
    // When a press took the turn to put that post up; null once it is up or
    // Slack did not take it.
    startPostClaimedAt: timestamp("start_post_claimed_at", {
      withTimezone: true,
    }),
    // When a look-around one's [Start] was last pressed while it was open,
    // whatever the press came to: its people did not let it go by.
    pressedAt: timestamp("pressed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "task_proposals_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "task_proposals_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }),
    foreignKey({
      name: "task_proposals_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }),
    // A delete of the conversation's records takes its turns, and these.
    foreignKey({
      name: "task_proposals_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_proposals_session_fk",
      columns: [table.startedSessionId],
      foreignColumns: [sessions.id],
    }),
    // A delete of the routine takes its runs, and these.
    foreignKey({
      name: "task_proposals_routine_run_fk",
      columns: [table.routineRunId],
      foreignColumns: [routineRuns.id],
    }).onDelete("cascade"),
    unique("task_proposals_turn_seq_uniq").on(table.turnId, table.seq),
    check("task_proposals_seq_check", sql`${table.seq} BETWEEN 0 AND 2`),
    index("task_proposals_topic_idx").on(table.topicId),
    index("task_proposals_target_idx")
      .on(table.workspaceId, table.agentId, table.targetKey)
      .where(sql`${table.targetKey} IS NOT NULL`),
    index("task_proposals_routine_run_idx")
      .on(table.routineRunId)
      .where(sql`${table.routineRunId} IS NOT NULL`),
    check(
      "task_proposals_source_kind_check",
      sql`CASE ${table.sourceKind}
        WHEN 'conversation' THEN ${table.conversationId} IS NOT NULL AND ${table.topicId} IS NOT NULL AND ${table.turnId} IS NOT NULL AND ${table.sourceTs} IS NOT NULL AND ${table.routineRunId} IS NULL AND ${table.targetKey} IS NULL
        WHEN 'look_around' THEN ${table.conversationId} IS NULL AND ${table.topicId} IS NULL AND ${table.turnId} IS NULL AND ${table.sourceTs} IS NULL AND ${table.routineRunId} IS NOT NULL AND ${table.targetKey} IS NOT NULL AND char_length(${table.targetKey}) BETWEEN 1 AND 1024
        ELSE false
      END`,
    ),
    check(
      "task_proposals_target_state_check",
      sql`${table.targetState} IS NULL OR (${table.sourceKind} = 'look_around' AND ${table.targetState} IN (${sql.raw(sqlList(LOOK_AROUND_TARGET_STATE_VALUES))}))`,
    ),
    check(
      "task_proposals_importance_check",
      sql`${table.importance} IS NULL OR (${table.sourceKind} = 'look_around' AND ${table.importance} IN (${sql.raw(sqlList(LOOK_AROUND_IMPORTANCE_VALUES))}))`,
    ),
    index("task_proposals_open_expiry_idx")
      .on(table.expiresAt)
      .where(sql`${table.state} = 'open'`),
    check(
      "task_proposals_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(TASK_PROPOSAL_STATE_VALUES))})`,
    ),
    check(
      "task_proposals_withdrawn_check",
      sql`${table.withdrawnReason} IS NULL OR (${table.state} = 'withdrawn' AND ${table.withdrawnReason} IN (${sql.raw(sqlList(TASK_PROPOSAL_WITHDRAWN_REASON_VALUES))}))`,
    ),
    check(
      "task_proposals_source_check",
      sql`${table.sourceTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
    check(
      "task_proposals_start_reply_check",
      sql`${table.startReplyTs} IS NULL OR (${table.state} = 'started' AND ${table.startReplyTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$')`,
    ),
    check(
      "task_proposals_start_post_check",
      sql`${table.startPostTs} IS NULL OR (${table.sourceKind} = 'look_around' AND ${table.startPostTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$')`,
    ),
    check(
      "task_proposals_shape_check",
      sql`${table.expiresAt} > ${table.openedAt} AND CASE ${table.state}
        WHEN 'open' THEN ${table.startedByUserId} IS NULL AND ${table.startedAt} IS NULL AND ${table.startedSessionId} IS NULL AND ${table.endedAt} IS NULL
        WHEN 'started' THEN ${table.startedByUserId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NULL
        ELSE ${table.startedByUserId} IS NULL AND ${table.startedAt} IS NULL AND ${table.startedSessionId} IS NULL AND ${table.endedAt} IS NOT NULL
      END`,
    ),
  ],
);

/**
 * A Slack message a task proposal came from, by its place alone: what a
 * delete of that message finds the proposal by.
 */
export const taskProposalSources = pgTable(
  "task_proposal_sources",
  {
    proposalId: uuid("proposal_id").$type<TaskProposalId>().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
  },
  (table) => [
    primaryKey({
      name: "task_proposal_sources_pkey",
      columns: [table.proposalId, table.teamId, table.channelId, table.ts],
    }),
    foreignKey({
      name: "task_proposal_sources_proposal_fk",
      columns: [table.proposalId],
      foreignColumns: [taskProposals.id],
    }).onDelete("cascade"),
    // A delete mark names a message by workspace, not agent.
    index("task_proposal_sources_message_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    check(
      "task_proposal_sources_slack_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.ts} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
  ],
);
