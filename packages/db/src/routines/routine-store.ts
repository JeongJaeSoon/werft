import { randomUUID } from "node:crypto";
import {
  type AnswerChannelsRead,
  type LookAroundSource,
  type ReceiptOperation,
  type RoutineKind,
  type RoutineRunReadReason,
  type RoutineRunReason,
  type RoutineSchedule,
  type RoutineSkipReason,
  type RoutineTimeZone,
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  type TurnStatus,
} from "@werft-ai/contracts";
import {
  changedList,
  LOOK_AROUND_CHANNEL_SHARED_CODE,
  LOOK_AROUND_SHARING_UNCONFIRMED_CODE,
  type LookAroundProposalStanding,
  type LookAroundRunMark,
  type LookAroundStopStore,
  nextFailStreak,
  type Principal,
  type RoutineAudit,
  type RoutineCreateInput,
  type RoutineRecord,
  type RoutineRunRead,
  type RoutineRunRecord,
  type RoutineRunResult,
  type RoutineRunState,
  type RoutineState,
  type RoutineStore,
  type RoutineToldUpdate,
  RoutineTransitionRefusedError,
  receiptActorOf,
  watchedChannels,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  callerKindOf,
  namedPeople,
  presentTeamSince,
  routineHoldOf,
  sessionCostSeenBy,
  sessionVisibleTo,
  userDisplayName,
} from "../access-control/index.ts";
import {
  findIdempotent,
  lockIdempotencyScope,
  UUID,
} from "../control-shared.ts";
import {
  decodeRoutineRunCursor,
  encodeRoutineRunCursor,
  microsecondText,
  rethrowCursorCastError,
} from "../cursors.ts";
import { turnCarriesRoutine } from "../github/index.ts";
import { oneRead } from "../one-read.ts";
import { recordUpdateSession } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { textArrayLiteral, UNPOSTED_REASONS_SQL } from "../schema-shared.ts";
import {
  budgetRefusedOnTurn,
  HEAVY_TOKEN_USE,
  insertAcceptance,
  lastTurnStatus,
  principalReceipt,
  routineTurnStatuses,
  sessionCleanedUp,
  sessionMadeUnderKey,
  sessionPart,
  sessionParts,
  sessionProviderTokens,
  turnAwaitsInput,
  unansweredInRun,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  writeFailedReceipt,
  writeSucceededReceipt,
  writeUncoveredReceipt,
} from "../succeeded-receipt.ts";
import { emptyFindings } from "./look-around-channels.ts";
import { leftNoPlaceToLookAt } from "./look-around-reads.ts";
import { requireRights } from "./routine-rights.ts";
import type { StoredPausedReason } from "./schema.ts";
import { pausedReasonOf, type StoredPause } from "./shared-channel-routines.ts";
import {
  lockedTeamStands,
  routineTeamOf,
  teamChangedAtOf,
} from "./team-change-routines.ts";

// The states each move may start from; any other move is refused.
const ROUTINE_MOVES = {
  on: ["paused"],
  paused: ["on"],
  ended: ["on", "paused"],
  deleted: ["on", "paused", "ended"],
} as const satisfies Record<RoutineState, readonly RoutineState[]>;
const RUN_MOVES = {
  ended: ["open"],
  failed: ["open"],
  skipped: ["open"],
} as const satisfies Partial<
  Record<RoutineRunState, readonly RoutineRunState[]>
>;

type Instant = Date | string;
// node-postgres reads bigint as text.
type Big = number | string;

type RoutineRow = StoredPause & {
  id: string;
  workspace_id: string;
  agent_id: string;
  created_by_user_id: string | null;
  name: string;
  instructions: string;
  instructions_by_user_id: string | null;
  instructions_by_kind: string | null;
  words_by_user_id: string | null;
  hidden_from_writer: boolean;
  name_by_user_id: string | null;
  name_hidden_from_writer: boolean;
  found_by_search: AnswerChannelsRead | null;
  told_updates: RoutineToldUpdate[] | null;
  schedule: RoutineSchedule;
  time_zone: RoutineTimeZone;
  installation_id: string;
  channel_id: string;
  thread_ts: string | null;
  run_token_max: Big | null;
  kind: RoutineKind;
  sources: LookAroundSource[] | null;
  updates_repository_id: string | null;
  includes_dependabot_alerts: boolean;
  state: RoutineState;
  next_run_at: Instant | null;
  consecutive_misses: number;
  maker_checked: boolean;
  revision: number;
  created_at: Instant;
  deleted_at: Instant | null;
};

type RunRow = {
  id: string;
  routine_id: string;
  scheduled_at: Instant;
  manual: boolean;
  state: RoutineRunState;
  reason: RoutineSkipReason | null;
  missed_count: number;
  notice_ts: string | null;
  session_id: string | null;
  turn_sequence: number | null;
  session_tokens_at_start: Big | null;
  session_tokens_at_end: Big | null;
  ended_at: Instant | null;
  marks: LookAroundRunMark[] | null;
};

// The receipt each console move writes.
const MOVE_OPERATIONS = {
  paused: "pause_routine",
  on: "resume_routine",
  deleted: "delete_routine",
} as const satisfies Record<Exclude<RoutineState, "ended">, ReceiptOperation>;
export const CREATE_OPERATION = "create_routine" satisfies ReceiptOperation;

const ms = (at: Instant) => new Date(at).getTime();
const msOrNull = (at: Instant | null) => (at === null ? null : ms(at));
const numberOrNull = (value: Big | null) =>
  value === null ? null : Number(value);
const instant = (at: number | null) =>
  at === null ? null : new Date(at).toISOString();

/** Whoever saved any of it again before its namer was kept may have named it. */
export const namedByOf = (
  row: Pick<RoutineRow, "name_by_user_id" | "revision" | "created_by_user_id">,
): string | null =>
  row.name_by_user_id ?? (row.revision === 0 ? row.created_by_user_id : null);

/**
 * Whose words they are after a save, and whether a part is hidden from that
 * person. Those saved as they were stay whose they were; where nobody is known
 * to have written them, they stay hidden from everyone.
 */
const writerAfter = (
  rewritten: boolean,
  saver: { by: string | null; hidden: boolean },
  before: { by: string | null; hidden: boolean },
) =>
  rewritten
    ? saver
    : { by: before.by, hidden: before.hidden || before.by === null };

function routineOf(row: RoutineRow): RoutineRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    createdByUserId: row.created_by_user_id,
    name: row.name,
    instructions: row.instructions,
    writtenByUserId:
      row.words_by_user_id ??
      row.instructions_by_user_id ??
      (row.instructions_by_kind === null ? row.created_by_user_id : null),
    hiddenFromWriter: row.hidden_from_writer,
    namedByUserId: namedByOf(row),
    nameHiddenFromWriter: row.name_hidden_from_writer,
    foundBySearch: row.found_by_search,
    closedToGuests: row.told_updates !== null,
    schedule: row.schedule,
    timeZone: row.time_zone,
    installationId: row.installation_id,
    channelId: row.channel_id,
    threadTs: row.thread_ts,
    runTokenMax: numberOrNull(row.run_token_max),
    kind: row.kind,
    sources: row.sources,
    updatesRepositoryId: row.updates_repository_id,
    includesDependabotAlerts: row.includes_dependabot_alerts,
    state: row.state,
    pausedReason: pausedReasonOf(row),
    nextRunAt: msOrNull(row.next_run_at),
    consecutiveMisses: row.consecutive_misses,
    makerChecked: row.maker_checked,
    revision: row.revision,
    createdAt: ms(row.created_at),
    deletedAt: msOrNull(row.deleted_at),
  };
}

function runOf(row: RunRow): RoutineRunRecord {
  return {
    id: row.id,
    routineId: row.routine_id,
    scheduledAt: ms(row.scheduled_at),
    manual: row.manual,
    state: row.state,
    reason: row.reason,
    missedCount: row.missed_count,
    noticeTs: row.notice_ts,
    sessionId: row.session_id,
    turnSequence: row.turn_sequence,
    sessionTokensAtStart: numberOrNull(row.session_tokens_at_start),
    sessionTokensAtEnd: numberOrNull(row.session_tokens_at_end),
    endedAt: msOrNull(row.ended_at),
  };
}

/**
 * A run's reason as it is read. No run fails with none stored but one closed
 * on a deleted source (`finishRun`), and those from before reasons were kept;
 * `sourceDeleted` is whether its session was stopped on one by the run's end.
 * A time skipped with an empty list of marks had no place to look at.
 */
const runReason = (
  row: Pick<RunRow, "state" | "reason" | "marks">,
  sourceDeleted: boolean,
): RoutineRunReadReason | null => {
  if (row.state === "failed" && row.reason === null && sourceDeleted) {
    return "source_deleted";
  }
  return row.reason === "unchanged" && row.marks?.length === 0
    ? "no_sources"
    : row.reason;
};

/**
 * A skip's reason as it is stored: an older api, up meanwhile or put back,
 * fails on one it does not know. An updates routine is kept from a channel by
 * its guests alone, so `toldSkip` reads back which of the two it was.
 */
const storedSkip = (reason: RoutineSkipReason): RoutineSkipReason =>
  reason === "channel_guests" ? "sharing_unconfirmed" : reason;

/** `storedSkip` read back, in SQL; `updates` is whether it is an updates one. */
const toldSkip = (reason: SQL, updates: SQL) =>
  sql`CASE WHEN ${reason} = 'sharing_unconfirmed' AND ${updates}
    THEN 'channel_guests' ELSE ${reason} END`;

/**
 * Whether the session is paused on a request of a routine's work that nobody
 * answered, as a value in SQL. A request a person's turn made is theirs to
 * answer, not the agent managers'.
 */
const sessionPausedForInput = (sessionId: SQL, agentId: SQL) =>
  sql`EXISTS (SELECT 1 FROM sessions pa
    WHERE pa.id = ${sessionId}
      AND pa.admission_state IN ('pausing', 'paused')
      AND pa.pause_reason = 'awaiting_input'
      AND EXISTS (SELECT 1 FROM pending_requests ask
        JOIN turns asking ON asking.id = ask.turn_id
        WHERE ask.session_id = pa.id
          AND ask.resolved_at IS NULL
          AND ${turnCarriesRoutine(sql`pa.id`, sql`asking.sequence`, agentId)}))`;

const pausedSet = (reason: StoredPausedReason) =>
  sql`paused_reason = ${reason}`;
const resumedSet = (nextRunAt: number | null, makerChecked: boolean) =>
  sql`paused_reason = NULL,
    next_run_at = ${instant(nextRunAt)}::timestamptz,
    consecutive_misses = 0,
    resumed_at = now(),
    maker_checked = maker_checked OR ${makerChecked}`;
const deletedSet = sql`paused_reason = NULL, deleted_at = now()`;

async function moveRoutine(
  executor: Database,
  routineId: string,
  to: RoutineState,
  set: SQL,
): Promise<RoutineRecord> {
  const [row] = rowsOf<RoutineRow>(
    await executor.execute(sql`
      UPDATE routines SET state = ${to}, ${set}
      WHERE id = ${routineId}::uuid
        AND state = ANY(${textArrayLiteral(ROUTINE_MOVES[to])})
      RETURNING *`),
  );
  if (row === undefined) {
    throw new RoutineTransitionRefusedError("routine", routineId, to);
  }
  return routineOf(row);
}

/** The workspace's routine, held, when it may still run; null otherwise. */
async function heldToRun(
  tx: Database,
  workspaceId: string,
  routineId: string,
): Promise<RoutineRecord | null> {
  const [row] = rowsOf<RoutineRow>(
    await tx.execute(sql`
      SELECT * FROM routines
      WHERE id = ${routineId}::uuid AND workspace_id = ${workspaceId}::uuid
        AND state IN ('on', 'paused')
      FOR UPDATE`),
  );
  return row === undefined ? null : routineOf(row);
}

/**
 * Writes the routine's misses in a row after one more result, under the
 * routine's lock. There a one-time routine with no time left is ended, its
 * one run being over, and any other is paused when it is `on` and the result
 * stops it: a crash between the two cannot leave it on past either. A run a
 * person started leaves its routine as it is.
 */
async function recordResult(
  tx: Database,
  run: Pick<RunRow, "routine_id" | "manual">,
  result: RoutineRunResult,
): Promise<{ routine: RoutineRecord; stopped: boolean }> {
  const routineId = run.routine_id;
  const [held] = rowsOf<RoutineRow>(
    await tx.execute(sql`
      SELECT * FROM routines WHERE id = ${routineId}::uuid FOR UPDATE`),
  );
  if (held === undefined) throw new Error("routine store: run's routine lost");
  if (run.manual) return { routine: routineOf(held), stopped: false };
  // A lockfile that could not be read is no miss of an updates routine: the
  // server reads it, and the routine runs again once it could.
  const { streak, stop } = nextFailStreak(
    held.consecutive_misses,
    held.updates_repository_id !== null && result === "source_unreadable"
      ? "unchanged"
      : result,
  );
  const [counted] = rowsOf<RoutineRow>(
    await tx.execute(sql`
      UPDATE routines SET consecutive_misses = ${streak}
      WHERE id = ${routineId}::uuid
      RETURNING *`),
  );
  if (counted === undefined) throw new Error("routine store: held row lost");
  // One with a time was edited to it since the run opened; one already ended
  // was, with its agent, while the run was open.
  if (
    counted.schedule.kind === "once" &&
    counted.next_run_at === null &&
    counted.state !== "deleted" &&
    counted.state !== "ended"
  ) {
    return {
      routine: await moveRoutine(
        tx,
        routineId,
        "ended",
        sql`paused_reason = NULL`,
      ),
      stopped: false,
    };
  }
  if (!stop || counted.state !== "on") {
    return { routine: routineOf(counted), stopped: false };
  }
  return {
    routine: await moveRoutine(tx, routineId, "paused", pausedSet("misses")),
    stopped: true,
  };
}

export async function insertRoutine(
  executor: Database,
  input: RoutineCreateInput,
  /** Null only where no caller is known: the record then says so. */
  principal: Principal | null,
): Promise<RoutineRecord> {
  const kind = principal && (await callerKindOf(executor, principal));
  // A change of the agent's managing team stops every routine made before it
  // and none made after, which its clock then tells apart.
  await executor.execute(
    sql`SELECT 1 FROM agents WHERE id = ${input.agentId}::uuid FOR SHARE`,
  );
  const [row] = rowsOf<RoutineRow>(
    await executor.execute(sql`
      INSERT INTO routines (id, workspace_id, agent_id, created_by_user_id,
        name, instructions, instructions_by_user_id, instructions_by_kind,
        words_by_user_id, hidden_from_writer, name_by_user_id,
        name_hidden_from_writer, found_by_search, told_updates, schedule,
        time_zone, installation_id,
        channel_id, thread_ts, run_token_max, kind, sources,
        updates_repository_id, includes_dependabot_alerts, state, next_run_at,
        maker_checked, created_at)
      VALUES (${input.id}::uuid, ${input.workspaceId}::uuid,
        ${input.agentId}::uuid, ${input.createdByUserId}::uuid,
        ${input.name}, ${input.instructions},
        ${kind && input.createdByUserId}::uuid, ${kind},
        ${kind && input.createdByUserId}::uuid,
        ${input.hiddenFromWriter ?? false},
        ${kind && input.createdByUserId}::uuid,
        ${input.nameHiddenFromWriter ?? false},
        ${input.foundBySearch ? JSON.stringify(input.foundBySearch) : null}::jsonb,
        ${input.toldUpdates?.length ? JSON.stringify(input.toldUpdates) : null}::jsonb,
        ${JSON.stringify(input.schedule)}::jsonb, ${input.timeZone},
        ${input.installationId}::uuid, ${input.channelId},
        ${input.threadTs}, ${input.runTokenMax}::bigint, ${input.kind},
        ${input.sources === null ? null : JSON.stringify(input.sources)}::jsonb,
        ${input.updatesRepositoryId ?? null},
        ${input.includesDependabotAlerts ?? false}, 'on',
        ${instant(input.nextRunAt)}::timestamptz, true, clock_timestamp())
      RETURNING *`),
  );
  if (row === undefined) throw new Error("routine store: insert lost");
  return routineOf(row);
}

/** Deletes the workspace's routine that updates the repository, if it has one. */
async function replaceUpdatesRoutine(
  tx: Database,
  { workspaceId, updatesRepositoryId }: RoutineCreateInput,
  principal: Principal,
): Promise<void> {
  // One at a time makes a repository's routine: there may be only one.
  await tx.execute(sql`
    SELECT 1 FROM catalog_repositories WHERE id = ${updatesRepositoryId}
    FOR NO KEY UPDATE`);
  const [present] = rowsOf<Pick<RoutineRow, "id" | "state">>(
    await tx.execute(sql`
      SELECT id, state FROM routines
      WHERE workspace_id = ${workspaceId}::uuid
        AND updates_repository_id = ${updatesRepositoryId}
        AND state <> 'deleted'
      FOR UPDATE`),
  );
  if (present === undefined) return;
  await moveRoutine(tx, present.id, "deleted", deletedSet);
  await writeSucceededReceipt(tx, principal, {
    id: randomUUID(),
    operation: MOVE_OPERATIONS.deleted,
    resource: { kind: "routine", id: present.id },
    workspaceId,
    result: { state_before: present.state, state_after: "deleted" },
  });
}

const createScope = (workspaceId: string, agentId: string, key: string) => ({
  principal: workspaceId,
  operation: CREATE_OPERATION,
  resource: agentId.toLowerCase(),
  key,
  actor: null,
  requestId: null,
});

const receiptTarget = (routine: RoutineRecord) => ({
  resource: { kind: "routine", id: routine.id },
  workspace_id: routine.workspaceId,
});

const askedOf = ({ asked }: Pick<RoutineAudit, "asked">) =>
  asked === undefined ? {} : { asked };

/**
 * When it ran before an edit and runs since, of one that changed that. Its name
 * and instructions are named as changed and never quoted: they are people's
 * words, and a receipt outlives those.
 */
function changedValues(
  before: RoutineRecord,
  after: RoutineRecord,
  changed: readonly string[],
) {
  if (!changed.includes("schedule")) return {};
  const values = ({ schedule, timeZone }: RoutineRecord) => ({
    schedule,
    time_zone: timeZone,
  });
  return { before: values(before), after: values(after) };
}

export function createPostgresRoutineStore(db: Database): RoutineStore {
  return {
    create: (input) => insertRoutine(db, input, null),

    holdOf: (routineId) => routineHoldOf(db, routineId),
    teamOf: (routineId) => routineTeamOf(db, routineId),
    forOneRead() {
      const one = oneRead(db);
      return {
        holdOf: (routineId) => routineHoldOf(one, routineId),
        teamOf: (routineId) => routineTeamOf(one, routineId),
      };
    },
    teamChangedAt: (agentId) => teamChangedAtOf(db, agentId),

    async find(workspaceId, routineId) {
      const [row] = rowsOf<RoutineRow>(
        await db.execute(sql`
          SELECT * FROM routines
          WHERE id = ${routineId}::uuid AND workspace_id = ${workspaceId}::uuid`),
      );
      return row === undefined ? null : routineOf(row);
    },

    async due(limit) {
      return rowsOf<RoutineRow>(
        await db.execute(sql`
          SELECT * FROM routines
          WHERE state = 'on' AND next_run_at <= now()
          ORDER BY next_run_at, id
          LIMIT ${limit}`),
      ).map(routineOf);
    },

    claim: (decide, only) =>
      db.transaction(async (tx) => {
        const one =
          only === undefined ? sql`` : sql`AND r.id = ${only.routineId}::uuid`;
        const [held] = rowsOf<
          RoutineRow & {
            db_now: Instant;
            previous_run_open: boolean;
            session_awaiting_input: boolean;
          }
        >(
          await tx.execute(sql`
            SELECT r.*, now() AS db_now,
              EXISTS (SELECT 1 FROM routine_runs o
                WHERE o.routine_id = r.id AND o.state = 'open')
                AS previous_run_open,
              ${sessionPausedForInput(
                // A thread's routine joins the thread's session, which a
                // first run has no earlier run to name; any other routine
                // joins the session of its latest run.
                sql`COALESCE((
                  SELECT l.session_id FROM session_links l
                  WHERE r.thread_ts IS NOT NULL
                    AND l.installation_id = r.installation_id
                    AND l.channel_id = r.channel_id
                    AND l.thread_id = r.thread_ts
                    AND l.role = 'primary'
                    AND l.workspace_id = r.workspace_id
                    AND l.agent_id = r.agent_id
                    AND l.session_id IS NOT NULL
                    AND l.closed_at IS NULL AND l.revoked_at IS NULL
                  ORDER BY l.created_at DESC LIMIT 1), (
                  SELECT o.session_id FROM routine_runs o
                  WHERE o.routine_id = r.id AND o.session_id IS NOT NULL
                  ORDER BY o.scheduled_at DESC LIMIT 1))`,
                sql`r.agent_id`,
              )}
                AS session_awaiting_input
            FROM routines r
            WHERE r.state = 'on' AND r.next_run_at <= now() ${one}
            ORDER BY r.next_run_at
            LIMIT 1
            FOR UPDATE OF r SKIP LOCKED`),
        );
        if (held === undefined) return null;
        const routine = routineOf(held);
        const decision = decide({
          routine,
          nowMs: ms(held.db_now),
          previousRunOpen: held.previous_run_open,
        });
        const { start, skipped } = decision;
        if (start !== null && skipped !== null) {
          throw new Error("routine store: a decision both starts and skips");
        }
        let run: RoutineRunRecord | null = null;
        if (start !== null || skipped !== null) {
          // The work a run was skipped behind: its session, last held by the
          // routine's latest run, was paused on a request nobody answered.
          const behindInput =
            held.session_awaiting_input &&
            (skipped?.reason === "previous_run_open" ||
              skipped?.reason === "thread_work_stopped");
          const values =
            start !== null
              ? sql`${instant(start)}::timestamptz, 'open', NULL, 0, NULL, false`
              : sql`${instant(skipped?.at ?? null)}::timestamptz, 'skipped',
                  ${skipped === null ? null : storedSkip(skipped.reason)},
                  ${skipped?.reason === "server_down" ? skipped.count : 0},
                  now(), ${behindInput}`;
          const marks =
            decision.marks === undefined
              ? null
              : JSON.stringify(decision.marks);
          const [inserted] = rowsOf<RunRow>(
            await tx.execute(sql`
              INSERT INTO routine_runs (id, routine_id, scheduled_at, state,
                reason, missed_count, ended_at, awaiting_input, marks)
              VALUES (gen_random_uuid(), ${routine.id}::uuid, ${values},
                ${marks}::jsonb)
              ON CONFLICT (routine_id, scheduled_at) DO NOTHING
              RETURNING *`),
          );
          run =
            inserted === undefined
              ? null
              : { ...runOf(inserted), reason: skipped?.reason ?? null };
        }
        const [moved] = rowsOf<RoutineRow>(
          await tx.execute(sql`
            UPDATE routines
            SET next_run_at = ${instant(decision.nextRunAt)}::timestamptz,
              maker_checked = maker_checked OR ${decision.maker === "in"}
            WHERE id = ${routine.id}::uuid
            RETURNING *`),
        );
        if (moved === undefined) {
          throw new Error("routine store: held row lost");
        }
        if (run?.state !== "skipped" || run.reason === null) {
          return { routine: routineOf(moved), run, stopped: false };
        }
        const counted = await recordResult(
          tx,
          { routine_id: routine.id, manual: run.manual },
          run.reason,
        );
        if (decision.maker !== "unseen") return { ...counted, run };
        // A one-time routine the maker's absence skipped is already ended; it
        // is told of like a paused one, whose notice words it differently.
        if (counted.routine.state === "ended") {
          return { routine: counted.routine, run, stopped: true };
        }
        if (counted.routine.state !== "on") return { ...counted, run };
        return {
          routine: await moveRoutine(
            tx,
            routine.id,
            "paused",
            pausedSet("misses"),
          ),
          run,
          stopped: true,
        };
      }),

    async openRuns(limit, after) {
      const later =
        after === undefined
          ? sql``
          : sql`AND (u.scheduled_at, u.id) >
              (${instant(after.scheduledAt)}::timestamptz, ${after.id}::uuid)`;
      return rowsOf<
        RunRow & {
          routine: RoutineRow;
          created_by_name: string | null;
          turns: TurnStatus[];
        }
      >(
        await db.execute(sql`
          SELECT u.*, row_to_json(r.*) AS routine,
            ${userDisplayName(sql`r.created_by_user_id`)} AS created_by_name,
            ${routineTurnStatuses(
              sql`u.session_id`,
              sql`u.routine_id`,
              sql`u.turn_sequence`,
            )} AS turns
          FROM routine_runs u
          JOIN routines r ON r.id = u.routine_id
          WHERE u.state = 'open' ${later}
          ORDER BY u.scheduled_at, u.id
          LIMIT ${limit}`),
      ).map((row) => ({
        routine: routineOf(row.routine),
        createdByName: row.created_by_name,
        run: runOf(row),
        turns: row.turns,
      }));
    },

    async lastMarks(routineId) {
      const [row] = rowsOf<{ marks: LookAroundRunMark[] | null }>(
        await db.execute(sql`
          SELECT CASE WHEN NOT EXISTS (
              SELECT 1 FROM task_proposals p
              WHERE p.routine_run_id = u.id
                AND p.withdrawn_reason IN (${UNPOSTED_REASONS_SQL}))
              AND u.unread_targets = '[]' AND ${leftNoPlaceToLookAt}
            THEN u.marks END AS marks
          FROM routine_runs u
          WHERE u.routine_id = ${routineId}::uuid AND u.state = 'ended'
            AND u.marks IS NOT NULL
          ORDER BY u.scheduled_at DESC
          LIMIT 1`),
      );
      return row?.marks ?? null;
    },

    async skipsBefore(run) {
      const at = sql`${instant(run.scheduledAt)}::timestamptz`;
      return rowsOf<{ reason: RoutineSkipReason; count: number }>(
        await db.execute(sql`
          SELECT ${toldSkip(sql`s.reason`, sql`r.updates_repository_id IS NOT NULL`)} AS reason,
            sum(greatest(s.missed_count, 1))::int AS count
          FROM routine_runs s JOIN routines r ON r.id = s.routine_id
          WHERE s.routine_id = ${run.routineId}::uuid
            AND s.state = 'skipped' AND s.scheduled_at < ${at}
            -- Before a place was chosen there was nothing to miss.
            AND s.marks IS DISTINCT FROM '[]'::jsonb
            AND s.scheduled_at > coalesce((
              SELECT max(p.scheduled_at) FROM routine_runs p
              WHERE p.routine_id = ${run.routineId}::uuid
                AND p.state <> 'skipped' AND p.scheduled_at < ${at}),
              '-infinity'::timestamptz)
          GROUP BY 1
          ORDER BY 1`),
      );
    },

    async joinedSession(sessionId) {
      if (!UUID.test(sessionId)) return null;
      const [row] = rowsOf<{
        last_turn: TurnStatus | null;
        awaits_input: boolean;
        source_deleted: boolean;
        stopped_on_deleted_source: boolean;
        provider_tokens: Big;
      }>(
        await db.execute(sql`
          SELECT ${lastTurnStatus(sql`s.id`)} AS last_turn,
            ${turnAwaitsInput(sql`s.id`)} AS awaits_input,
            s.source_deleted_at IS NOT NULL AS source_deleted,
            s.source_deleted_at IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM turns t
              WHERE t.session_id = s.id
                AND t.status IN ('running', 'needs_input')
            ) AS stopped_on_deleted_source,
            ${sessionProviderTokens(sql`s.id`)} AS provider_tokens
          FROM sessions s WHERE s.id = ${sessionId}::uuid`),
      );
      return row === undefined
        ? null
        : {
            lastTurn: row.last_turn,
            awaitsInput: row.awaits_input,
            sourceDeleted: row.source_deleted,
            stoppedOnDeletedSource: row.stopped_on_deleted_source,
            providerTokens: Number(row.provider_tokens),
          };
    },

    openedSession: ({ id }, workspaceId) =>
      sessionMadeUnderKey(db, { principal: workspaceId, key: id }),

    pause: (routineId, reason) =>
      moveRoutine(db, routineId, "paused", pausedSet(reason)),

    resume: (routineId, nextRunAt, makerChecked) =>
      moveRoutine(db, routineId, "on", resumedSet(nextRunAt, makerChecked)),

    remove: (routineId) => moveRoutine(db, routineId, "deleted", deletedSet),

    attachRunSession: (runId, session) =>
      db.transaction(async (tx) => {
        const [row] = rowsOf<RunRow>(
          await tx.execute(sql`
            UPDATE routine_runs
            SET session_id = ${session.sessionId}::uuid,
              session_tokens_at_start = ${session.sessionTokensAtStart}::bigint,
              turn_sequence = ${session.turnSequence}::integer,
              notice_ts = ${session.noticeTs}
            WHERE id = ${runId}::uuid AND state = 'open'
            RETURNING *`),
        );
        if (row === undefined) {
          throw new RoutineTransitionRefusedError("run", runId, "open");
        }
        const [updates] = rowsOf<{ id: string }>(
          await tx.execute(sql`
            SELECT updates_repository_id AS id FROM routines
            WHERE id = ${row.routine_id}::uuid
              AND updates_repository_id IS NOT NULL`),
        );
        if (updates !== undefined) {
          await recordUpdateSession(tx, session.sessionId, updates.id);
        }
        await emptyFindings(tx, runId);
        return runOf(row);
      }),

    finishRun: (
      runId: string,
      state: "ended" | "failed",
      reason: RoutineRunReason | null = null,
    ) =>
      db.transaction(async (tx) => {
        // Left out of the row and told as it is read (`runReason`): an older
        // api, up meanwhile or put back, fails on a reason it does not know.
        const stored = reason === "source_deleted" ? null : reason;
        const [row] = rowsOf<RunRow>(
          await tx.execute(sql`
            UPDATE routine_runs SET state = ${state}, ended_at = now(),
              reason = ${state === "failed" ? stored : null},
              session_tokens_at_end = ${sessionProviderTokens(sql`routine_runs.session_id`)}
            WHERE id = ${runId}::uuid
              AND state = ANY(${textArrayLiteral(RUN_MOVES[state])})
            RETURNING *`),
        );
        if (row === undefined) {
          throw new RoutineTransitionRefusedError("run", runId, state);
        }
        await emptyFindings(tx, runId);
        const { routine, stopped } = await recordResult(
          tx,
          row,
          state === "ended"
            ? "succeeded"
            : reason === "source_deleted"
              ? reason
              : "failed",
        );
        return { run: runOf(row), stopped: stopped ? routine : null };
      }),

    // An account's refusal and a session limit's are each an `error` event
    // BUDGET_EXCEEDED on the turn; a limit the engine reached inside the
    // turn is its terminal reason.
    async runBudgetRefused(run) {
      if (run.sessionId === null || run.turnSequence === null) return false;
      const [row] = rowsOf<{ refused: boolean }>(
        await db.execute(sql`
          SELECT EXISTS (
            SELECT 1 FROM turns t
            WHERE t.session_id = ${run.sessionId}::uuid
              AND t.requester_kind = 'routine'
              AND t.requester_id = ${run.routineId}::text
              AND t.sequence >= ${run.turnSequence}
              AND (t.terminal_reason = ${TURN_BUDGET_EXCEEDED_REASON}
                OR ${budgetRefusedOnTurn(sql`t.session_id`, sql`t.id`)})
          ) AS refused`),
      );
      return row?.refused === true;
    },

    skipRun: (runId, reason) =>
      db.transaction(async (tx) => {
        const [row] = rowsOf<RunRow>(
          await tx.execute(sql`
            UPDATE routine_runs SET state = 'skipped', reason = ${storedSkip(reason)},
              missed_count = ${reason === "server_down" ? 1 : 0},
              ended_at = now()
            WHERE id = ${runId}::uuid
              AND state = ANY(${textArrayLiteral(RUN_MOVES.skipped)})
            RETURNING *`),
        );
        if (row === undefined) {
          throw new RoutineTransitionRefusedError("run", runId, "skipped");
        }
        await emptyFindings(tx, runId);
        // Not a miss (`countsTowardStop`), but it ends a one-time routine.
        await recordResult(tx, row, reason);
        return { ...runOf(row), reason };
      }),

    async runs(routineId) {
      return rowsOf<RunRow>(
        await db.execute(sql`
          SELECT * FROM routine_runs
          WHERE routine_id = ${routineId}::uuid
          ORDER BY scheduled_at DESC`),
      ).map(runOf);
    },

    async list(workspaceId, agentId) {
      return rowsOf<RoutineRow>(
        await db.execute(sql`
          SELECT * FROM routines
          WHERE workspace_id = ${workspaceId}::uuid
            AND agent_id = ${agentId}::uuid AND state <> 'deleted'
          ORDER BY created_at DESC, id DESC`),
      ).map(routineOf);
    },

    makerOf: ({ workspaceId, createdByUserId }) =>
      namedPeople(db, workspaceId, [createdByUserId]),

    async runPage(routineId, page) {
      const before =
        page.cursor === undefined
          ? sql``
          : sql`AND u.scheduled_at < ${decodeRoutineRunCursor(page.cursor).at}::timestamptz`;
      // One still to be tried again keeps the code of its last try.
      const failedAs = (code: string) =>
        sql`coalesce(card.status, post.status) = 'failed'
          AND coalesce(card.error_code, post.error_code) = ${code}`;
      const rows = rowsOf<
        RunRow & {
          told_reason: RunRow["reason"];
          source_deleted: boolean;
          session_visible: boolean;
          session_tokens_now: Big | null;
          cost_usd: string | null;
          paused_for_tokens: boolean;
          paused_for_input: boolean;
          unanswered_calls: number;
          proposals: RoutineRunRead["proposals"];
          channels: RoutineRunRead["channels"];
          place_reads: RoutineRunRead["placeReads"];
          total: number;
          cursor_at: string;
        }
      >(
        await db
          .execute(sql`
            SELECT u.*,
              ${toldSkip(
                sql`u.reason`,
                sql`EXISTS (SELECT 1 FROM routines x WHERE x.id = u.routine_id
                  AND x.updates_repository_id IS NOT NULL)`,
              )} AS told_reason,
              EXISTS (SELECT 1 FROM sessions s
                WHERE s.id = u.session_id
                  AND s.source_deleted_at <= u.ended_at) AS source_deleted,
              EXISTS (SELECT 1 FROM ${sessions}
                WHERE ${sessions.id} = u.session_id
                  AND ${sessionVisibleTo(db, page.viewer)}
                  AND NOT ${sessionCleanedUp(sessions.id)}) AS session_visible,
              CASE WHEN u.state = 'open'
                THEN ${sessionProviderTokens(sql`u.session_id`)}
              END AS session_tokens_now,
              CASE WHEN coalesce(u.session_tokens_at_start, 0) = 0
                AND NOT EXISTS (SELECT 1 FROM routine_runs x
                  WHERE x.session_id = u.session_id AND x.id <> u.id)
                THEN (SELECT ${sessions.costUsd}::text FROM ${sessions}
                  WHERE ${sessions.id} = u.session_id
                    AND ${sessionVisibleTo(db, page.viewer)}
                    AND NOT ${sessionCleanedUp(sessions.id)}
                    AND ${sessionCostSeenBy(db, page.viewer)})
              END AS cost_usd,
              u.state = 'open' AND EXISTS (
                SELECT 1 FROM sessions s
                WHERE s.id = u.session_id
                  AND s.admission_state IN ('pausing', 'paused')
                  AND s.pause_reason = ${HEAVY_TOKEN_USE}
              ) AS paused_for_tokens,
              u.awaiting_input OR (u.state = 'open'
                AND ${sessionPausedForInput(
                  sql`u.session_id`,
                  sql`(SELECT x.agent_id FROM routines x WHERE x.id = u.routine_id)`,
                )})
                AS paused_for_input,
              ${unansweredInRun({
                sessionId: sql`u.session_id`,
                from: sql`u.turn_sequence`,
                until: sql`(SELECT min(later.turn_sequence)
                  FROM routine_runs later
                  WHERE later.session_id = u.session_id
                    AND later.turn_sequence > u.turn_sequence)`,
                agentId: sql`(SELECT x.agent_id FROM routines x WHERE x.id = u.routine_id)`,
              })} AS unanswered_calls,
              (SELECT json_build_object(
                  'open', count(*) FILTER (WHERE p.state = 'open'
                    AND p.expires_at > now()),
                  'started', count(*) FILTER (WHERE p.state = 'started'),
                  'expired', count(*) FILTER (WHERE p.state = 'expired'
                    OR (p.state = 'open' AND p.expires_at <= now())),
                  'withdrawn', count(*) FILTER (WHERE p.state = 'withdrawn'),
                  'unposted', count(*) FILTER (WHERE
                    p.withdrawn_reason IN (${UNPOSTED_REASONS_SQL})
                    OR coalesce(card.status, post.status)
                      NOT IN ('pending', 'sending', 'sent')
                    OR (card.status IS NULL AND (p.state = 'expired'
                      OR (p.state = 'open' AND p.expires_at <= now())))),
                  'unposted_channel_shared', count(*) FILTER (WHERE
                    ${failedAs(LOOK_AROUND_CHANNEL_SHARED_CODE)}),
                  'unposted_sharing_unconfirmed', count(*) FILTER (WHERE
                    ${failedAs(LOOK_AROUND_SHARING_UNCONFIRMED_CODE)}),
                  'unposted_refused', count(*) FILTER (WHERE
                    p.withdrawn_reason = 'unposted'
                    -- Closed by Werft, never offered to Slack.
                    AND coalesce(card.status, post.status) = 'failed'
                    AND coalesce(card.error_code, post.error_code, '')
                      NOT IN (${TURN_EMERGENCY_STOPPED_REASON}, 'not_addressed')),
                  'unread', jsonb_array_length(u.unread_targets))
                FROM task_proposals p
                LEFT JOIN slack_outbox card
                  ON card.dedupe_key = 'look_around_proposal:' || p.id::text
                LEFT JOIN slack_outbox post
                  ON post.dedupe_key = 'look_around_post:' || u.id::text
                WHERE p.routine_run_id = u.id)
                AS proposals,
              (SELECT coalesce(json_agg(json_build_object(
                  'channelId', lc.channel_id, 'name', lc.channel_name,
                  'state', lc.state, 'reason', lc.reason, 'posts', lc.posts)
                  ORDER BY lc.channel_id), '[]')
                FROM look_around_channels lc WHERE lc.run_id = u.id)
                AS channels,
              (SELECT count(*)::int FROM routine_runs every
                WHERE every.routine_id = ${routineId}::uuid) AS total,
              ${microsecondText(sql`u.scheduled_at`)} AS cursor_at
            FROM routine_runs u
            WHERE u.routine_id = ${routineId}::uuid ${before}
            ORDER BY u.scheduled_at DESC
            LIMIT ${page.size + 1}`)
          .catch(rethrowCursorCastError),
      );
      const shown = rows.slice(0, page.size);
      const last = shown.at(-1);
      return {
        runs: shown.map(
          (row): RoutineRunRead => ({
            ...runOf(row),
            reason: runReason(
              { ...row, reason: row.told_reason },
              row.source_deleted,
            ),
            sessionId: row.session_visible ? row.session_id : null,
            sessionTokensNow: numberOrNull(row.session_tokens_now),
            costUsd: row.cost_usd,
            pausedForTokens: row.paused_for_tokens,
            pausedForInput: row.paused_for_input,
            unansweredCalls: row.unanswered_calls,
            proposals: row.proposals,
            channels: row.channels,
            placeReads: row.place_reads,
          }),
        ),
        total: rows[0]?.total ?? 0,
        nextCursor:
          rows.length > page.size && last !== undefined
            ? encodeRoutineRunCursor({ at: last.cursor_at })
            : null,
      };
    },

    async runSums(routineId, since) {
      const from = sql`${instant(since)}::timestamptz`;
      const [row] = rowsOf<{
        team_since: Date | string | null;
        runs: number;
        proposals: number;
        started: number;
        cost_usd: string;
      }>(
        await db.execute(sql`
          WITH team AS (
            SELECT ${presentTeamSince(sql`r.agent_id`)} AS since
            FROM routines r WHERE r.id = ${routineId}::uuid
          ), of_month AS (
            SELECT id, session_id, scheduled_at FROM routine_runs
            WHERE routine_id = ${routineId}::uuid AND scheduled_at >= ${from}
          ), ran AS (
            SELECT id FROM of_month
            WHERE scheduled_at >= (SELECT since FROM team)
          ), made AS (
            SELECT p.state FROM task_proposals p
            WHERE p.routine_run_id IN (SELECT id FROM ran)
          )
          SELECT (SELECT since FROM team WHERE since > ${from}) AS team_since,
            (SELECT count(*)::int FROM ran) AS runs,
            (SELECT count(*)::int FROM made) AS proposals,
            (SELECT count(*)::int FROM made WHERE state = 'started')
              AS started,
            (SELECT coalesce(sum(${sessionPart.costUsd}), 0)::text
              FROM ${sessionParts(
                sql`sessions.id IN (SELECT session_id FROM of_month)`,
              )}
              WHERE ${sessionPart.until} = 'infinity') AS cost_usd`),
      );
      if (row === undefined) throw new Error("no sums");
      return {
        teamSince: row.team_since === null ? null : new Date(row.team_since),
        runs: row.runs,
        proposals: row.proposals,
        started: row.started,
        costUsd: row.cost_usd,
      };
    },

    createAudited: (input, teamChangedAt, audit) =>
      db.transaction(async (tx) => {
        const scope = createScope(
          input.workspaceId,
          input.agentId,
          audit.idempotencyKey,
        );
        await lockIdempotencyScope(tx, scope);
        const existing = await findIdempotent(tx, scope);
        if (existing !== undefined) {
          if (existing.payloadHash !== audit.payloadHash) {
            return { outcome: "conflict" as const };
          }
          const routineId = (existing.result as { routine_id?: unknown })
            ?.routine_id;
          const [row] = rowsOf<RoutineRow>(
            await tx.execute(sql`
              SELECT * FROM routines
              WHERE id = ${String(routineId)}::uuid
                AND workspace_id = ${input.workspaceId}::uuid`),
          );
          if (row === undefined) throw new Error("routine store: replay lost");
          return {
            outcome: "replayed" as const,
            routine: routineOf(row),
            receiptId: existing.receiptId,
          };
        }
        await requireRights(tx, audit, input.agentId);
        if (!(await lockedTeamStands(tx, input.agentId, teamChangedAt))) {
          return { outcome: "team_changed" as const };
        }
        if (input.updatesRepositoryId) {
          await replaceUpdatesRoutine(tx, input, audit.principal);
        }
        const routine = await insertRoutine(tx, input, audit.principal);
        await insertAcceptance(
          tx,
          principalReceipt(audit.principal, {
            id: audit.receiptId,
            ownerId: audit.principal.ownerId,
            actor: receiptActorOf(audit.principal),
            operation: CREATE_OPERATION,
            targetRef: receiptTarget(routine),
            status: "succeeded",
            result: {
              routine_id: routine.id,
              name: routine.name,
              schedule_kind: routine.schedule.kind,
              time_zone: routine.timeZone,
              channel_id: routine.channelId,
              thread_ts: routine.threadTs,
              run_token_max: routine.runTokenMax,
              ...(routine.updatesRepositoryId !== null && {
                updates_repository_id: routine.updatesRepositoryId,
                includes_dependabot_alerts: routine.includesDependabotAlerts,
              }),
              ...askedOf(audit),
            },
          }),
          { ...scope, payloadHash: audit.payloadHash },
        );
        return {
          outcome: "created" as const,
          routine,
          receiptId: audit.receiptId,
        };
      }),

    moveAudited: (workspaceId, routineId, move, audit) =>
      db.transaction(async (tx) => {
        const [row] = rowsOf<RoutineRow>(
          await tx.execute(sql`
            SELECT * FROM routines
            WHERE id = ${routineId}::uuid
              AND workspace_id = ${workspaceId}::uuid
            FOR UPDATE`),
        );
        if (row === undefined) return null;
        const before = routineOf(row);
        // An ended routine opens no more runs, so a pause has nothing to change.
        if (
          before.state === move.to ||
          (before.state === "ended" && move.to === "paused")
        ) {
          return { routine: before, receiptId: null };
        }
        await requireRights(tx, audit, before.agentId);
        if (
          move.to === "on" &&
          !(await lockedTeamStands(tx, before.agentId, move.teamChangedAt))
        ) {
          return "team_changed" as const;
        }
        const routine = await moveRoutine(
          tx,
          routineId,
          move.to,
          move.to === "paused"
            ? pausedSet("person")
            : move.to === "on"
              ? resumedSet(move.nextRunAt, move.makerChecked)
              : deletedSet,
        );
        const receiptId = await writeSucceededReceipt(tx, audit.principal, {
          id: audit.receiptId,
          operation: MOVE_OPERATIONS[move.to],
          resource: { kind: "routine", id: routine.id },
          workspaceId,
          result: {
            state_before: before.state,
            state_after: routine.state,
            ...askedOf(audit),
          },
        });
        return { routine, receiptId };
      }),

    setChannelsAudited: (workspaceId, routineId, change, audit) =>
      db.transaction(async (tx) => {
        const [row] = rowsOf<RoutineRow>(
          await tx.execute(sql`
            SELECT * FROM routines
            WHERE id = ${routineId}::uuid
              AND workspace_id = ${workspaceId}::uuid
              AND kind = 'look_around' AND state <> 'deleted'
            FOR UPDATE`),
        );
        if (row === undefined) return null;
        await requireRights(tx, audit, routineOf(row).agentId);
        const sources = row.sources ?? [];
        const before = watchedChannels(sources);
        const after = changedList(
          before.map((held) => held.channelId),
          change,
        );
        if (after === null) return "list_changed" as const;
        if (
          before.length === after.length &&
          after.every((id) => before.some((held) => held.channelId === id))
        ) {
          return { routine: routineOf(row), receiptId: null };
        }
        const next: LookAroundSource[] = [
          ...sources.filter((source) => source.kind !== "channel"),
          ...after.map(
            (channelId) =>
              before.find((held) => held.channelId === channelId) ?? {
                id: randomUUID(),
                kind: "channel" as const,
                channelId,
              },
          ),
        ];
        const [set] = rowsOf<RoutineRow>(
          await tx.execute(sql`
            UPDATE routines SET sources = ${JSON.stringify(next)}::jsonb
            WHERE id = ${routineId}::uuid
            RETURNING *`),
        );
        if (set === undefined) throw new Error("routine store: held row lost");
        const receiptId = await writeSucceededReceipt(tx, audit.principal, {
          id: audit.receiptId,
          operation: "set_routine_channels",
          resource: { kind: "routine", id: routineId },
          workspaceId,
          result: {
            channel_ids_before: before.map((held) => held.channelId),
            channel_ids_after: after,
          },
        });
        return { routine: routineOf(set), receiptId };
      }),

    saveAudited: (workspaceId, routineId, save, audit) =>
      db.transaction(async (tx) => {
        const kind = await callerKindOf(tx, audit.principal);
        const before = await heldToRun(tx, workspaceId, routineId);
        if (before === null) return null;
        if (save.revision !== undefined && save.revision !== before.revision) {
          return "moved" as const;
        }
        await requireRights(tx, audit, before.agentId);
        if (
          !(await lockedTeamStands(tx, before.agentId, audit.teamChangedAt))
        ) {
          return "team_changed" as const;
        }
        const {
          name = before.name,
          times = before,
          includesDependabotAlerts = before.includesDependabotAlerts,
          instructions,
        } = save;
        const rewritten =
          save.overHidden === true || instructions !== before.instructions;
        const renamed = save.nameOverHidden === true || name !== before.name;
        const saver = audit.principal.actor?.userId ?? null;
        const words = writerAfter(
          rewritten,
          { by: saver, hidden: save.hiddenFromWriter },
          { by: before.writtenByUserId, hidden: before.hiddenFromWriter },
        );
        const naming = writerAfter(
          renamed,
          { by: saver, hidden: save.nameHiddenFromWriter ?? false },
          { by: before.namedByUserId, hidden: before.nameHiddenFromWriter },
        );
        const [row] = rowsOf<RoutineRow>(
          await tx.execute(sql`
            UPDATE routines SET name = ${name}, instructions = ${instructions},
              instructions_by_user_id = ${saver}::uuid,
              instructions_by_kind = ${kind},
              words_by_user_id = ${words.by}::uuid,
              hidden_from_writer = ${words.hidden},
              name_by_user_id = ${naming.by}::uuid,
              name_hidden_from_writer = ${naming.hidden},
              found_by_search = CASE WHEN NOT ${rewritten}::boolean
                THEN found_by_search END,
              schedule = ${JSON.stringify(times.schedule)}::jsonb,
              time_zone = ${times.timeZone},
              next_run_at = ${instant(times.nextRunAt)}::timestamptz,
              includes_dependabot_alerts = ${includesDependabotAlerts},
              revision = revision + 1
            WHERE id = ${routineId}::uuid
            RETURNING *`),
        );
        if (row === undefined) throw new Error("routine store: held row lost");
        const changed = [
          ...(renamed ? ["name"] : []),
          ...(rewritten ? ["instructions"] : []),
          ...(save.times === undefined ? [] : ["schedule"]),
          ...(includesDependabotAlerts === before.includesDependabotAlerts
            ? []
            : ["includes_dependabot_alerts"]),
        ];
        const receiptId = await writeSucceededReceipt(tx, audit.principal, {
          id: audit.receiptId,
          operation: audit.operation,
          resource: { kind: "routine", id: routineId },
          workspaceId,
          result:
            audit.operation === "edit_routine"
              ? {
                  changed,
                  ...changedValues(before, routineOf(row), changed),
                  ...askedOf(audit),
                }
              : { changed: changed.length > 0 },
        });
        return { routine: routineOf(row), receiptId };
      }),

    async saveRefused(workspaceId, routineId, uncovered, audit) {
      await writeUncoveredReceipt(db, audit.principal, {
        id: audit.receiptId,
        operation: audit.operation,
        resource: { kind: "routine", id: routineId },
        workspaceId,
        uncovered,
      });
    },

    runNowAudited: (workspaceId, routineId, way, audit) =>
      db.transaction(async (tx) => {
        const routine = await heldToRun(tx, workspaceId, routineId);
        if (routine === null) return null;
        await requireRights(tx, audit, routine.agentId);
        if (
          !(await lockedTeamStands(tx, routine.agentId, audit.teamChangedAt))
        ) {
          return "team_changed" as const;
        }
        const receipt = {
          id: audit.receiptId,
          operation: "run_routine" as const,
          resource: { kind: "routine", id: routineId },
          workspaceId,
        };
        const [open] = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM routine_runs
            WHERE routine_id = ${routineId}::uuid AND state = 'open'`),
        );
        const block = open === undefined ? way.block : "previous_run_open";
        if (block !== null) {
          await writeFailedReceipt(tx, audit.principal, {
            ...receipt,
            result: { reason_code: block, ...askedOf(audit) },
            error: {
              code: "AGENT_NOT_RUNNABLE",
              message: "No run of the routine opened",
            },
          });
          return { block };
        }
        const runId = randomUUID();
        await tx.execute(sql`
          INSERT INTO routine_runs (id, routine_id, scheduled_at, state,
            manual, marks)
          VALUES (${runId}::uuid, ${routineId}::uuid, now(), 'open', true,
            ${way.marks === undefined ? null : JSON.stringify(way.marks)}::jsonb)`);
        await writeSucceededReceipt(tx, audit.principal, {
          ...receipt,
          result: { run_id: runId, ...askedOf(audit) },
        });
        return { runId };
      }),
  };
}

/**
 * Where a look-around routine's runs stand since it last came on. An expired
 * proposal was ignored, or left out when its card never went up in Slack for
 * anyone to answer; one open, started or withdrawn stands as it is. Runs a
 * person started are left out.
 */
export function createPostgresLookAroundStops(
  db: Database,
): LookAroundStopStore {
  return {
    async standingsOfRun(runId) {
      const [held] = rowsOf<RoutineRow>(
        await db.execute(sql`
          SELECT ro.* FROM routines ro
          JOIN routine_runs r ON r.routine_id = ro.id
          WHERE r.id = ${runId}::uuid
            AND ro.kind = 'look_around' AND ro.state = 'on'`),
      );
      if (held === undefined) return null;
      const runs = rowsOf<RunRow & { standings: LookAroundProposalStanding[] }>(
        await db.execute(sql`
          SELECT r.*, coalesce(json_agg(
              CASE WHEN p.state = 'expired' AND p.pressed_at IS NULL
                THEN 'ignored' ELSE p.state END
              ORDER BY p.id) FILTER (WHERE p.id IS NOT NULL), '[]'::json)
            AS standings
          FROM routine_runs r
          LEFT JOIN task_proposals p ON p.routine_run_id = r.id
            AND (p.state <> 'expired' OR EXISTS (SELECT 1 FROM slack_outbox card
              WHERE card.dedupe_key = 'look_around_proposal:' || p.id::text
                AND card.status = 'sent'))
          WHERE r.routine_id = ${held.id}::uuid AND NOT r.manual
            AND (${held.resumed_at}::timestamptz IS NULL
              OR r.created_at >= ${held.resumed_at}::timestamptz)
          GROUP BY r.id
          ORDER BY r.scheduled_at, r.created_at, r.id`),
      );
      return {
        routine: routineOf(held),
        resumedAt: msOrNull(held.resumed_at),
        runs: runs.map(({ standings, ...run }) => ({
          run: runOf(run),
          standings,
        })),
      };
    },

    async pauseIgnored(routineId, resumedAt) {
      const [row] = rowsOf<RoutineRow>(
        await db.execute(sql`
          UPDATE routines SET state = 'paused', ${pausedSet("ignored")}
          WHERE id = ${routineId}::uuid
            AND kind = 'look_around' AND state = 'on'
            AND date_trunc('milliseconds', resumed_at)
              IS NOT DISTINCT FROM ${instant(resumedAt)}::timestamptz
          RETURNING *`),
      );
      return row === undefined ? null : routineOf(row);
    },
  };
}
