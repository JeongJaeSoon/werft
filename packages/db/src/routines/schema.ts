import type {
  AnswerChannelsRead,
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  LookAroundSource,
  LookAroundTargetKey,
  RoutineKind,
  RoutineSchedule,
  RoutineSkipReason,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import type {
  ConversationRoutineDraft,
  LookAroundPlaceRead,
  RoutinePausedReason,
  RoutineRunState,
  RoutineState,
  RoutineToldUpdate,
  UpdateUnderWay,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  agents,
  catalogRepositories,
  conversations,
  conversationTopics,
  conversationTurns,
  memberTeams,
  sessions,
  slackInstallations,
  workspaces,
} from "../schema.ts";
import { type PersonKind, sqlList } from "../schema-shared.ts";

type RoutineProposalState = "open" | "started" | "expired";

const ROUTINE_KIND_VALUES = [
  "task",
  "look_around",
] as const satisfies readonly RoutineKind[];
export const ROUTINE_STATE_VALUES = [
  "on",
  "paused",
  "ended",
  "deleted",
] as const satisfies readonly RoutineState[];
/**
 * What `paused_reason` stores. `channel_shared` is stored as `person` with
 * `channel_shared_at`: a release before it reads no other word, and may run
 * beside this one or be rolled back to.
 */
export const ROUTINE_PAUSED_REASON_VALUES = [
  "person",
  "misses",
  "ignored",
  "managing_team_changed",
] as const satisfies readonly RoutinePausedReason[];
export type StoredPausedReason = (typeof ROUTINE_PAUSED_REASON_VALUES)[number];
export const ROUTINE_RUN_STATE_VALUES = [
  "open",
  "ended",
  "skipped",
  "failed",
] as const satisfies readonly RoutineRunState[];
export const ROUTINE_SKIP_REASON_VALUES = [
  "previous_run_open",
  "server_down",
  "failed",
  "agent_stopped",
  "no_agent_admin",
  "place_unreachable",
  "thread_work_stopped",
  "budget_refused",
  "budget_zero",
  "provider_refused",
  "membership_unconfirmed",
  "guest_instructions",
  "writer_unconfirmed",
  "channel_shared",
  "sharing_unconfirmed",
  "unchanged",
  "source_unreadable",
  "awaited_input",
] as const satisfies readonly RoutineSkipReason[];
const ROUTINE_SCHEDULE_KIND_VALUES = [
  "once",
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "every_hours",
] as const satisfies readonly RoutineSchedule["kind"][];

const SLACK_ID = "'^[A-Za-z0-9_-]{1,64}$'";
const SLACK_TS = "'^[0-9]{1,20}\\.[0-9]{1,20}$'";
const LOCAL_TIME = "'^([01][0-9]|2[0-3]):[0-5][0-9]$'";

/**
 * An agent's task on a schedule, posting in a Slack channel of its install:
 * under a new notice each run, or in one thread when `thread_ts` is set; or
 * in the agent's talk with the team `talk_team_id`, where each run is a new
 * thread. A look-around one only reads its `sources` and is made in a channel.
 * Deleting keeps the row, so its runs stay its record.
 */
export const routines = pgTable(
  "routines",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").notNull(),
    // No foreign key: the record outlives the account.
    createdByUserId: uuid("created_by_user_id"),
    name: text().notNull(),
    instructions: text().notNull(),
    // Who wrote them last and what they were to the workspace then. Both null
    // on a routine from before they were kept, whose maker wrote them.
    instructionsByUserId: uuid("instructions_by_user_id"),
    instructionsByKind: text("instructions_by_kind").$type<PersonKind>(),
    // The channels a search found the posts in that the instructions were
    // written from; null once a person changes them.
    foundBySearch: jsonb("found_by_search").$type<AnswerChannelsRead>(),
    // The package updates the turn that proposed it was told of: their ids and
    // channels, never the words; null for none. No guest is to know of such a
    // routine, whatever a person changes in it since.
    toldUpdates: jsonb("told_updates").$type<RoutineToldUpdate[]>(),
    // Counts the saves of what a person edits, so one of an older read is
    // refused.
    revision: integer().notNull().default(0),
    schedule: jsonb().$type<RoutineSchedule>().notNull(),
    timeZone: text("time_zone").$type<RoutineTimeZone>().notNull(),
    installationId: uuid("installation_id"),
    channelId: text("channel_id"),
    threadTs: text("thread_ts"),
    talkTeamId: uuid("talk_team_id").references(() => memberTeams.id),
    // Who put it in that talk, or last turned it on there: no run opens once
    // they may not write in it. No foreign key, as of its maker.
    talkByUserId: uuid("talk_by_user_id"),
    // `next_run_at` of one in a talk, which a release that knows none leaves
    // alone: it would look for a channel to run it in.
    talkNextRunAt: timestamp("talk_next_run_at", { withTimezone: true }),
    runTokenMax: bigint("run_token_max", { mode: "number" }),
    kind: text().$type<RoutineKind>().notNull().default("task"),
    // A look-around routine's watched places; null on a task routine.
    sources: jsonb().$type<LookAroundSource[]>(),
    // The repository whose packages a task routine keeps updated: a run with
    // nothing to update is skipped, and none of them may merge.
    updatesRepositoryId: text("updates_repository_id").references(
      () => catalogRepositories.id,
    ),
    // Whether its runs are told of what Dependabot found too. True only once
    // an owner saved it having been told that its channel then reads of it.
    includesDependabotAlerts: boolean("includes_dependabot_alerts")
      .notNull()
      .default(false),
    state: text().$type<RoutineState>().notNull(),
    pausedReason: text("paused_reason").$type<StoredPausedReason>(),
    // When a share of its channel last paused it: why it is paused, until it
    // is turned back on (`resumed_at`).
    channelSharedAt: timestamp("channel_shared_at", { withTimezone: true }),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    consecutiveMisses: integer("consecutive_misses").notNull().default(0),
    // False on a routine of a release that did not ask for its maker in a
    // private channel when it was turned on: its next run time asks.
    makerChecked: boolean("maker_checked").notNull().default(false),
    // When a person last turned it back on; a look-around one counts its
    // ignored runs from then, or from its making when never.
    resumedAt: timestamp("resumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "routines_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "routines_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    index("routines_agent_idx").on(table.workspaceId, table.agentId),
    index("routines_due_idx")
      .on(table.nextRunAt)
      .where(sql`${table.state} = 'on' AND ${table.nextRunAt} IS NOT NULL`),
    index("routines_talk_due_idx")
      .on(table.talkNextRunAt)
      .where(sql`${table.state} = 'on' AND ${table.talkNextRunAt} IS NOT NULL`),
    uniqueIndex("routines_updates_repository_key")
      .on(table.workspaceId, table.updatesRepositoryId)
      .where(
        sql`${table.updatesRepositoryId} IS NOT NULL AND ${table.state} <> 'deleted'`,
      ),
    check(
      "routines_updates_repository_check",
      sql`${table.updatesRepositoryId} IS NULL OR ${table.kind} = 'task'`,
    ),
    check(
      "routines_value_check",
      sql`${table.name} <> '' AND ${table.instructions} <> '' AND ${table.timeZone} <> '' AND ${table.schedule}->>'kind' IN (${sql.raw(sqlList(ROUTINE_SCHEDULE_KIND_VALUES))}) AND ${table.channelId} ~ ${sql.raw(SLACK_ID)} AND (${table.threadTs} IS NULL OR ${table.threadTs} ~ ${sql.raw(SLACK_TS)}) AND ${table.consecutiveMisses} >= 0`,
    ),
    check(
      "routines_place_check",
      sql`CASE WHEN ${table.talkTeamId} IS NULL THEN ${table.installationId} IS NOT NULL AND ${table.channelId} IS NOT NULL AND ${table.talkByUserId} IS NULL AND ${table.talkNextRunAt} IS NULL ELSE ${table.installationId} IS NULL AND ${table.channelId} IS NULL AND ${table.threadTs} IS NULL AND ${table.nextRunAt} IS NULL AND ${table.talkByUserId} IS NOT NULL AND ${table.kind} = 'task' END`,
    ),
    // An empty list is a look-around whose places no one chose yet.
    check(
      "routines_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(ROUTINE_KIND_VALUES))}) AND CASE WHEN ${table.kind} = 'look_around' THEN ${table.threadTs} IS NULL AND ${table.sources} IS NOT NULL AND jsonb_typeof(${table.sources}) = 'array' ELSE ${table.sources} IS NULL END`,
    ),
    check(
      "routines_run_token_max_check",
      sql`${table.runTokenMax} IS NULL OR ${table.runTokenMax} > 0`,
    ),
    check(
      "routines_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(ROUTINE_STATE_VALUES))}) AND (${table.state} = 'paused') = (${table.pausedReason} IS NOT NULL) AND (${table.pausedReason} IS NULL OR ${table.pausedReason} IN (${sql.raw(sqlList(ROUTINE_PAUSED_REASON_VALUES))})) AND (${table.pausedReason} IS DISTINCT FROM 'ignored' OR ${table.kind} = 'look_around') AND (${table.state} = 'deleted') = (${table.deletedAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * A routine a person asked for in a Slack channel, posted as a draft card by
 * the turn that read it. Leaves `open` once: `started` by someone, which made
 * its routine, or `expired`. `thread_ts`: the thread its runs go on in, else
 * each run goes under a new notice. Goes with its turn.
 */
export const routineProposals = pgTable(
  "routine_proposals",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").$type<ConversationId>().notNull(),
    topicId: uuid("topic_id").$type<ConversationTopicId>().notNull(),
    turnId: uuid("turn_id").$type<ConversationTurnId>().notNull(),
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts"),
    // The model's reading of the routine, its schedule as the server read it.
    draft: jsonb().$type<ConversationRoutineDraft>().notNull(),
    // As its routine keeps it.
    foundBySearch: jsonb("found_by_search").$type<AnswerChannelsRead>(),
    state: text().$type<RoutineProposalState>().notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // No foreign key: the record outlives the account.
    startedByUserId: uuid("started_by_user_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    routineId: uuid("routine_id"),
  },
  (table) => [
    foreignKey({
      name: "routine_proposals_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "routine_proposals_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }),
    foreignKey({
      name: "routine_proposals_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }),
    // A delete of the conversation's records takes its turns, and these.
    foreignKey({
      name: "routine_proposals_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "routine_proposals_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    foreignKey({
      name: "routine_proposals_routine_fk",
      columns: [table.routineId],
      foreignColumns: [routines.id],
    }),
    unique("routine_proposals_turn_uniq").on(table.turnId),
    index("routine_proposals_topic_idx").on(table.topicId),
    index("routine_proposals_open_expiry_idx")
      .on(table.expiresAt)
      .where(sql`${table.state} = 'open'`),
    check(
      "routine_proposals_value_check",
      sql`${table.channelId} ~ ${sql.raw(SLACK_ID)} AND (${table.threadTs} IS NULL OR ${table.threadTs} ~ ${sql.raw(SLACK_TS)}) AND ${table.expiresAt} > ${table.openedAt}`,
    ),
    check(
      "routine_proposals_state_check",
      sql`CASE ${table.state}
        WHEN 'started' THEN ${table.startedByUserId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.routineId} IS NOT NULL
        WHEN 'open' THEN ${table.startedByUserId} IS NULL AND ${table.startedAt} IS NULL AND ${table.routineId} IS NULL
        WHEN 'expired' THEN ${table.startedByUserId} IS NULL AND ${table.startedAt} IS NULL AND ${table.routineId} IS NULL
        ELSE false
      END`,
    ),
  ],
);

/**
 * An agent's overnight digest: whether one goes up in each channel its
 * routines report to, and the hours it covers on the clocks of `time_zone`.
 * No row until someone saves it.
 */
export const agentRoutineDigests = pgTable(
  "agent_routine_digests",
  {
    agentId: uuid("agent_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    enabled: boolean().notNull(),
    startsAt: text("starts_at").notNull(),
    endsAt: text("ends_at").notNull(),
    timeZone: text("time_zone").notNull(),
    // The last end of those hours that is dealt with; a save sets it to now,
    // so hours that were over before it get no digest.
    handledAt: timestamp("handled_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_routine_digests_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "agent_routine_digests_value_check",
      sql`${table.startsAt} ~ ${sql.raw(LOCAL_TIME)} AND ${table.endsAt} ~ ${sql.raw(LOCAL_TIME)} AND ${table.startsAt} <> ${table.endsAt} AND ${table.timeZone} <> ''`,
    ),
  ],
);

/**
 * One scheduled time of a routine: run, or skipped with its reason; or a run
 * a person started. One row per time, and one `open` run per routine at most.
 */
export const routineRuns = pgTable(
  "routine_runs",
  {
    id: uuid().primaryKey(),
    routineId: uuid("routine_id")
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    // Started by a person, at `scheduled_at`: it is no time of the schedule,
    // so how it goes neither ends the routine nor counts toward stopping it.
    manual: boolean().notNull().default(false),
    state: text().$type<RoutineRunState>().notNull(),
    reason: text().$type<RoutineSkipReason>(),
    missedCount: integer("missed_count").notNull().default(0),
    noticeTs: text("notice_ts"),
    // Not unique: a thread routine's runs share its thread's session.
    sessionId: uuid("session_id").references(() => sessions.id),
    // `turns.sequence` in the session; no foreign key to that busy table.
    turnSequence: integer("turn_sequence"),
    sessionTokensAtStart: bigint("session_tokens_at_start", {
      mode: "number",
    }),
    // Read when the run ends: a person may go on in its thread after that.
    sessionTokensAtEnd: bigint("session_tokens_at_end", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // Not written any more: a routine's GitHub writes are not refused for
    // being a routine's. The column stays so no migration drops it.
    githubWriteBlockedAt: timestamp("github_write_blocked_at", {
      withTimezone: true,
    }),
    // A skipped run only: the work it would have joined was paused on a
    // request nobody answered when its time came.
    awaitingInput: boolean("awaiting_input").notNull().default(false),
    // A look-around run only: the mark of change each place it watches had
    // when its time came, which the next time compares with.
    marks: jsonb().$type<{ sourceId: string; mark: string | null }[]>(),
    // A look-around run only: the targets it left to the next run, as whether
    // they changed since their last proposal could not be read.
    unreadTargets: jsonb("unread_targets")
      .$type<LookAroundTargetKey[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    // A look-around run only: which places it read, as judged once it was
    // over; null until then, and on one an older release ended.
    placeReads: jsonb("place_reads").$type<LookAroundPlaceRead[]>(),
    // An updates routine's run skipped as `unchanged` only: the update open
    // when its time came. Apart from `reason`, whose values an older api
    // would fail on.
    updateUnderWay: jsonb("update_under_way").$type<UpdateUnderWay>(),
    // The team whose talk its routine was in when its time came: where a run
    // that got no session is told of. Null for one of a channel.
    talkTeamId: uuid("talk_team_id"),
    // Who asked the session to go on with what the run left undone, once. No
    // foreign key: the record outlives the account.
    continuedByUserId: uuid("continued_by_user_id"),
    continuedAt: timestamp("continued_at", { withTimezone: true }),
  },
  (table) => [
    unique("routine_runs_scheduled_uniq").on(
      table.routineId,
      table.scheduledAt,
    ),
    uniqueIndex("routine_runs_open_uniq")
      .on(table.routineId)
      .where(sql`${table.state} = 'open'`),
    index("routine_runs_session_idx")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL`),
    index("routine_runs_ended_idx").on(table.endedAt),
    check(
      "routine_runs_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(ROUTINE_RUN_STATE_VALUES))}) AND (${table.state} = 'open') = (${table.endedAt} IS NULL)`,
    ),
    // A failed run may lack its reason: one an older release ended has none.
    check(
      "routine_runs_reason_check",
      sql`(${table.state} <> 'skipped' OR ${table.reason} IS NOT NULL) AND (${table.reason} IS NULL OR ${table.state} IN ('skipped', 'failed')) AND (${table.reason} IS NULL OR ${table.reason} IN (${sql.raw(sqlList([...ROUTINE_SKIP_REASON_VALUES].sort()))}))`,
    ),
    check(
      "routine_runs_missed_check",
      sql`${table.missedCount} >= 0 AND (${table.reason} IS NOT DISTINCT FROM 'server_down') = (${table.missedCount} >= 1)`,
    ),
    check(
      "routine_runs_value_check",
      sql`(${table.noticeTs} IS NULL OR ${table.noticeTs} ~ ${sql.raw(SLACK_TS)}) AND (${table.turnSequence} IS NULL OR ${table.turnSequence} >= 1) AND (${table.sessionTokensAtStart} IS NULL OR ${table.sessionTokensAtStart} >= 0)`,
    ),
    check(
      "routine_runs_end_tokens_check",
      sql`${table.sessionTokensAtEnd} IS NULL OR ${table.sessionTokensAtEnd} >= 0`,
    ),
  ],
);
