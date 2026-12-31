import {
  type ConversationTopicId,
  type ConversationTurnId,
  type PushRoot,
  type SessionId,
  TASK_INTERPRETATION_TEXT_MAX,
  WAIT_END_REASON_VALUES,
  WAIT_HELD_REASON_VALUES,
  WAIT_STATE_VALUES,
  type WaitEndReason,
  type WaitHeldReason,
  type WaitId,
  type WaitState,
} from "@werft-ai/contracts";
import { WAIT_FAILURE_SHAPES_KEPT } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  agents,
  conversationTopics,
  conversationTurns,
  sessions,
} from "../schema.ts";
import {
  retireColumns,
  STORED_WAIT_KIND_VALUES,
  type StoredWaitKind,
  sqlList,
} from "../schema-shared.ts";

/** What a wait for a time has in its target's columns (`dueAt`). */
export const TIME_WAIT_NAMES = {
  targetKind: "slack_reply",
  repositoryId: "-",
  slackThreadKey: "time",
} as const;

/**
 * What an agent hangs on to carry on once something outside happens: one row
 * from arming to its end. A woken turn that arms again puts the same row back
 * to `waiting`, so who asked, the end date and the failures seen carry over
 * without being copied. The place is a session or a conversation topic, each
 * with the turn that armed it last. One open row stands for a place and a target:
 * arming it again changes the row. The note, the agent's own words, is kept
 * only while the row is open, or till its end date once a restart of the
 * session ended it, and the baseline holds the numbers seen at arming, never
 * text.
 */
export const agentWaits = pgTable(
  "agent_waits",
  {
    id: uuid().primaryKey().$type<WaitId>(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    sessionId: uuid("session_id")
      .$type<SessionId>()
      .references(() => sessions.id, { onDelete: "cascade" }),
    // The session's turn that armed it: whose request a woken turn carries on.
    armedTurnSequence: integer("armed_turn_sequence"),
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    armedTurnId: uuid("armed_turn_id").$type<ConversationTurnId>(),
    // The mention in the thread it rests on, which a chain never changes.
    sourceTs: text("source_ts"),
    targetKind: text("target_kind").$type<StoredWaitKind>().notNull(),
    repositoryId: text("repository_id"),
    // 0 for a commit with no pull request: the version before this one reads
    // null as a wait on a push, and stops reading every wait at a row that
    // names neither.
    pullRequestNumber: integer("pull_request_number"),
    // The commit whose checks it waits for; null for one armed before that.
    commitSha: text("commit_sha"),
    // Retired: the session's own push a wait of an earlier version waits on
    // first, and the branch it goes to. v0.9.0 still reads the branch.
    pushIntentId: uuid("push_intent_id"),
    pushBranch: text("push_branch"),
    slackThreadKey: text("slack_thread_key"),
    // The time a wait for one was set for, and when it is looked at next while
    // it waits: null once its time was seen to come. Till then its
    // `next_check_at` is its end date. The version before this one takes the
    // row for a reply's in a session, which it lists and never wakes; its
    // inbox needs the name of a repository, so the row has one that is none.
    dueAt: timestamp("due_at", { withTimezone: true }),
    dueCheckAt: timestamp("due_check_at", { withTimezone: true }),
    baseline: jsonb().$type<Record<string, number>>().notNull().default({}),
    note: text(),
    // Armed by the server on a pull request the session opened: it goes on
    // from review to review until that one is over. With no note, no person
    // asked for the review it waits for now.
    followsReviews: boolean("follows_reviews").notNull().default(false),
    // Armed by a turn no person asked for, on what no person waits for: the
    // turns it wakes are no person's either.
    unasked: boolean().notNull().default(false),
    state: text().$type<WaitState>().notNull(),
    // The person who asked first; a chain of woken turns never changes it.
    askedByKind: text("asked_by_kind").$type<"user" | "slack_user">().notNull(),
    askedById: text("asked_by_id").notNull(),
    // When the person who asked was last told a result or a stop.
    toldAt: timestamp("told_at", { withTimezone: true }),
    // When they last opened its stop from their inbox; a later stop shows again.
    askerSeenAt: timestamp("asker_seen_at", { withTimezone: true }),
    // Hashes of the last failure shapes, oldest first.
    failureShapes: text("failure_shapes")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    heldReason: text("held_reason").$type<WaitHeldReason>(),
    heldAt: timestamp("held_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // The wake number: the key a turn is stood up once by.
    wakeCount: integer("wake_count").notNull().default(0),
    wokenAt: timestamp("woken_at", { withTimezone: true }),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
    // When Slack is asked again about writers it said nothing of, and how
    // often it was for this wake: the wait is not judged meanwhile.
    authorCheckAt: timestamp("author_check_at", { withTimezone: true }),
    authorChecks: integer("author_checks").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason").$type<WaitEndReason>(),
    // The wait a restart ended that a person armed again as this one. No
    // foreign key: a session's cleanup takes both rows.
    rearmedFrom: uuid("rearmed_from").$type<WaitId>(),
    // That person as a turn's requester, whose request it carries on in place
    // of its arming turn's, until a turn arms it again.
    askerRoot: jsonb("asker_root").$type<PushRoot>(),
  },
  (table) => [
    foreignKey({
      name: "agent_waits_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "agent_waits_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }),
    // A delete of the conversation's records takes its turns, and these.
    foreignKey({
      name: "agent_waits_armed_turn_fk",
      columns: [table.armedTurnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    // One open row for a place and a target, by the kind of target: a pull
    // request is named by its repository and number, a thread by its key. The
    // times all have one name, so a session has one of them open.
    uniqueIndex("agent_waits_open_pull_request_uniq")
      .on(
        sql`coalesce(${table.sessionId}, ${table.topicId})`,
        table.targetKind,
        table.repositoryId,
        table.pullRequestNumber,
      )
      .where(
        sql`${table.state} <> 'ended' AND ${table.repositoryId} IS NOT NULL`,
      ),
    // The one above takes rows with no number yet as all different.
    uniqueIndex("agent_waits_open_push_uniq")
      .on(
        sql`coalesce(${table.sessionId}, ${table.topicId})`,
        table.targetKind,
        table.repositoryId,
        table.pushBranch,
      )
      .where(
        sql`${table.state} <> 'ended' AND ${table.repositoryId} IS NOT NULL AND ${table.pullRequestNumber} IS NULL`,
      ),
    uniqueIndex("agent_waits_open_thread_uniq")
      .on(
        sql`coalesce(${table.sessionId}, ${table.topicId})`,
        table.slackThreadKey,
      )
      .where(
        sql`${table.state} <> 'ended' AND ${table.slackThreadKey} IS NOT NULL`,
      ),
    index("agent_waits_due_check_idx")
      .on(table.dueCheckAt)
      .where(sql`${table.state} = 'waiting' AND ${table.dueAt} IS NOT NULL`),
    index("agent_waits_next_check_idx")
      .on(table.nextCheckAt)
      .where(sql`${table.state} <> 'ended'`),
    index("agent_waits_author_check_idx")
      .on(table.authorCheckAt)
      .where(sql`${table.authorCheckAt} IS NOT NULL`),
    // Armed again once, however often the button is pressed.
    uniqueIndex("agent_waits_rearmed_from_uniq")
      .on(table.rearmedFrom)
      .where(sql`${table.rearmedFrom} IS NOT NULL`),
    index("agent_waits_kept_note_idx")
      .on(table.expiresAt)
      .where(sql`${table.state} = 'ended' AND ${table.note} IS NOT NULL`),
    index("agent_waits_session_idx").on(table.sessionId),
    index("agent_waits_topic_idx").on(table.topicId),
    index("agent_waits_armed_turn_idx").on(table.armedTurnId),
    index("agent_waits_agent_idx").on(
      table.workspaceId,
      table.agentId,
      table.createdAt,
    ),
    check(
      "agent_waits_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(WAIT_STATE_VALUES))})`,
    ),
    check(
      "agent_waits_target_kind_check",
      sql`${table.targetKind} IN (${sql.raw(sqlList(STORED_WAIT_KIND_VALUES))})`,
    ),
    check(
      "agent_waits_held_reason_check",
      sql`${table.heldReason} IS NULL OR ${table.heldReason} IN (${sql.raw(sqlList(WAIT_HELD_REASON_VALUES))})`,
    ),
    check(
      "agent_waits_end_reason_check",
      sql`${table.endReason} IS NULL OR ${table.endReason} IN (${sql.raw(sqlList(WAIT_END_REASON_VALUES))})`,
    ),
    check(
      "agent_waits_place_check",
      sql`(${table.sessionId} IS NULL) = (${table.armedTurnSequence} IS NULL)
        AND (${table.topicId} IS NULL) = (${table.armedTurnId} IS NULL)
        AND (${table.topicId} IS NULL) = (${table.sourceTs} IS NULL)
        AND num_nonnulls(${table.sessionId}, ${table.topicId}) = 1`,
    ),
    check(
      "agent_waits_target_check",
      sql`CASE
        WHEN ${table.dueAt} IS NOT NULL
          THEN ${table.sessionId} IS NOT NULL AND ${table.targetKind} = ${sql.raw(`'${TIME_WAIT_NAMES.targetKind}'`)}
            AND ${table.pullRequestNumber} IS NULL
            AND coalesce(${table.repositoryId} = ${sql.raw(`'${TIME_WAIT_NAMES.repositoryId}'`)} AND ${table.slackThreadKey} = ${sql.raw(`'${TIME_WAIT_NAMES.slackThreadKey}'`)}, false)
        WHEN ${table.targetKind} IN ('pr_checks', 'pr_review', 'pr_merged')
          THEN ${table.repositoryId} IS NOT NULL AND char_length(${table.repositoryId}) BETWEEN 1 AND 256
            AND coalesce(${table.pullRequestNumber} > 0 OR (${table.pullRequestNumber} = 0 AND ${table.commitSha} IS NOT NULL), ${table.pushIntentId} IS NOT NULL)
            AND ${table.slackThreadKey} IS NULL
        WHEN ${table.targetKind} = 'slack_reply'
          THEN ${table.slackThreadKey} IS NOT NULL AND char_length(${table.slackThreadKey}) BETWEEN 1 AND 256
            AND ${table.repositoryId} IS NULL AND ${table.pullRequestNumber} IS NULL
      END`,
    ),
    check(
      "agent_waits_due_check",
      sql`${table.dueCheckAt} IS NULL OR ${table.dueAt} IS NOT NULL`,
    ),
    check(
      "agent_waits_push_check",
      sql`(${table.pushIntentId} IS NULL) = (${table.pushBranch} IS NULL)
        AND (${table.pushBranch} IS NULL OR char_length(${table.pushBranch}) BETWEEN 1 AND 256)
        AND (${table.pushIntentId} IS NULL OR (${table.sessionId} IS NOT NULL AND ${table.repositoryId} IS NOT NULL))`,
    ),
    check(
      "agent_waits_commit_check",
      sql`${table.commitSha} IS NULL OR (${table.targetKind} = 'pr_checks' AND ${table.commitSha} ~ '^[0-9a-f]{40}$')`,
    ),
    check(
      "agent_waits_baseline_check",
      sql`jsonb_typeof(${table.baseline}) = 'object'`,
    ),
    check(
      "agent_waits_note_check",
      sql`${table.note} IS NULL OR char_length(${table.note}) BETWEEN 1 AND ${sql.raw(String(TASK_INTERPRETATION_TEXT_MAX))}`,
    ),
    check(
      "agent_waits_asked_by_check",
      sql`${table.askedByKind} IN ('user', 'slack_user') AND char_length(${table.askedById}) BETWEEN 1 AND 128`,
    ),
    // At most the last few, and each a sha256 hash: never the failure's text.
    check(
      "agent_waits_failure_shapes_check",
      sql`cardinality(${table.failureShapes}) <= ${sql.raw(String(WAIT_FAILURE_SHAPES_KEPT))}
        AND (cardinality(${table.failureShapes}) = 0 OR array_to_string(${table.failureShapes}, ',') ~ '^[0-9a-f]{64}(,[0-9a-f]{64})*$')`,
    ),
    check("agent_waits_wake_count_check", sql`${table.wakeCount} >= 0`),
    // An end date is always set, and lies after the row was made.
    check(
      "agent_waits_expiry_check",
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
    // A held row says why and when; the pair may outlive the hold, as the
    // notice of a resume names the day it was held.
    check(
      "agent_waits_held_check",
      sql`(${table.heldReason} IS NULL) = (${table.heldAt} IS NULL)
        AND (${table.state} <> 'held' OR ${table.heldReason} IS NOT NULL)`,
    ),
    // Ended says how and when, and keeps no note but one a restart ended, for
    // whoever arms it again; an open row says neither.
    check(
      "agent_waits_ended_check",
      sql`CASE ${table.state}
        WHEN 'ended' THEN ${table.endReason} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND (${table.note} IS NULL OR ${table.endReason} = 'restarted')
        ELSE ${table.endReason} IS NULL AND ${table.endedAt} IS NULL
      END`,
    ),
  ],
);
retireColumns(agentWaits, "pushIntentId", "pushBranch");
