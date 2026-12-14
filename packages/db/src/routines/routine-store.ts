import type {
  RoutineSchedule,
  RoutineSkipReason,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import {
  type RoutinePausedReason,
  type RoutineRecord,
  type RoutineRunRecord,
  type RoutineRunState,
  type RoutineState,
  type RoutineStore,
  RoutineTransitionRefusedError,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { textArrayLiteral } from "../schema-shared.ts";
import { rowsOf } from "../statement-rows.ts";

// The states each move may start from; any other move is refused.
const ROUTINE_MOVES = {
  on: ["paused"],
  paused: ["on"],
  deleted: ["on", "paused"],
} as const satisfies Record<RoutineState, readonly RoutineState[]>;
const RUN_MOVES = {
  ended: ["open"],
  failed: ["open"],
} as const satisfies Partial<
  Record<RoutineRunState, readonly RoutineRunState[]>
>;

type Instant = Date | string;
// node-postgres reads bigint as text.
type Big = number | string;

type RoutineRow = {
  id: string;
  workspace_id: string;
  agent_id: string;
  created_by_user_id: string | null;
  name: string;
  instructions: string;
  schedule: RoutineSchedule;
  time_zone: RoutineTimeZone;
  installation_id: string;
  channel_id: string;
  thread_ts: string | null;
  run_token_max: Big | null;
  state: RoutineState;
  paused_reason: RoutinePausedReason | null;
  next_run_at: Instant | null;
  consecutive_misses: number;
  created_at: Instant;
  deleted_at: Instant | null;
};

type RunRow = {
  id: string;
  routine_id: string;
  scheduled_at: Instant;
  state: RoutineRunState;
  reason: RoutineSkipReason | null;
  missed_count: number;
  notice_ts: string | null;
  session_id: string | null;
  turn_sequence: number | null;
  session_tokens_at_start: Big | null;
  ended_at: Instant | null;
};

const ms = (at: Instant) => new Date(at).getTime();
const msOrNull = (at: Instant | null) => (at === null ? null : ms(at));
const numberOrNull = (value: Big | null) =>
  value === null ? null : Number(value);
const instant = (at: number | null) =>
  at === null ? null : new Date(at).toISOString();

function routineOf(row: RoutineRow): RoutineRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    createdByUserId: row.created_by_user_id,
    name: row.name,
    instructions: row.instructions,
    schedule: row.schedule,
    timeZone: row.time_zone,
    installationId: row.installation_id,
    channelId: row.channel_id,
    threadTs: row.thread_ts,
    runTokenMax: numberOrNull(row.run_token_max),
    state: row.state,
    pausedReason: row.paused_reason,
    nextRunAt: msOrNull(row.next_run_at),
    consecutiveMisses: row.consecutive_misses,
    createdAt: ms(row.created_at),
    deletedAt: msOrNull(row.deleted_at),
  };
}

function runOf(row: RunRow): RoutineRunRecord {
  return {
    id: row.id,
    routineId: row.routine_id,
    scheduledAt: ms(row.scheduled_at),
    state: row.state,
    reason: row.reason,
    missedCount: row.missed_count,
    noticeTs: row.notice_ts,
    sessionId: row.session_id,
    turnSequence: row.turn_sequence,
    sessionTokensAtStart: numberOrNull(row.session_tokens_at_start),
    endedAt: msOrNull(row.ended_at),
  };
}

export function createPostgresRoutineStore(db: Database): RoutineStore {
  const moveRoutine = async (
    routineId: string,
    to: RoutineState,
    set: SQL,
  ): Promise<RoutineRecord> => {
    const [row] = rowsOf<RoutineRow>(
      await db.execute(sql`
        UPDATE routines SET state = ${to}, ${set}
        WHERE id = ${routineId}::uuid
          AND state = ANY(${textArrayLiteral(ROUTINE_MOVES[to])})
        RETURNING *`),
    );
    if (row === undefined) {
      throw new RoutineTransitionRefusedError("routine", routineId, to);
    }
    return routineOf(row);
  };

  return {
    async create(input) {
      const [row] = rowsOf<RoutineRow>(
        await db.execute(sql`
          INSERT INTO routines (id, workspace_id, agent_id, created_by_user_id,
            name, instructions, schedule, time_zone, installation_id,
            channel_id, thread_ts, run_token_max, state, next_run_at)
          VALUES (${input.id}::uuid, ${input.workspaceId}::uuid,
            ${input.agentId}::uuid, ${input.createdByUserId}::uuid,
            ${input.name}, ${input.instructions},
            ${JSON.stringify(input.schedule)}::jsonb, ${input.timeZone},
            ${input.installationId}::uuid, ${input.channelId},
            ${input.threadTs}, ${input.runTokenMax}::bigint, 'on',
            ${instant(input.nextRunAt)}::timestamptz)
          RETURNING *`),
      );
      if (row === undefined) throw new Error("routine store: insert lost");
      return routineOf(row);
    },

    async find(workspaceId, routineId) {
      const [row] = rowsOf<RoutineRow>(
        await db.execute(sql`
          SELECT * FROM routines
          WHERE id = ${routineId}::uuid AND workspace_id = ${workspaceId}::uuid`),
      );
      return row === undefined ? null : routineOf(row);
    },

    claim: (decide) =>
      db.transaction(async (tx) => {
        const [held] = rowsOf<
          RoutineRow & { db_now: Instant; previous_run_open: boolean }
        >(
          await tx.execute(sql`
            SELECT r.*, now() AS db_now,
              EXISTS (SELECT 1 FROM routine_runs o
                WHERE o.routine_id = r.id AND o.state = 'open')
                AS previous_run_open
            FROM routines r
            WHERE r.state = 'on' AND r.next_run_at <= now()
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
          const values =
            start !== null
              ? sql`${instant(start)}::timestamptz, 'open', NULL, 0, NULL`
              : sql`${instant(skipped?.at ?? null)}::timestamptz, 'skipped',
                  ${skipped?.reason ?? null},
                  ${skipped?.reason === "server_down" ? skipped.count : 0},
                  now()`;
          const [inserted] = rowsOf<RunRow>(
            await tx.execute(sql`
              INSERT INTO routine_runs (id, routine_id, scheduled_at, state,
                reason, missed_count, ended_at)
              VALUES (gen_random_uuid(), ${routine.id}::uuid, ${values})
              ON CONFLICT (routine_id, scheduled_at) DO NOTHING
              RETURNING *`),
          );
          run = inserted === undefined ? null : runOf(inserted);
        }
        const miss = run?.state === "skipped" && decision.countsAsMiss ? 1 : 0;
        const [moved] = rowsOf<RoutineRow>(
          await tx.execute(sql`
            UPDATE routines
            SET next_run_at = ${instant(decision.nextRunAt)}::timestamptz,
              consecutive_misses = consecutive_misses + ${miss}
            WHERE id = ${routine.id}::uuid
            RETURNING *`),
        );
        if (moved === undefined) {
          throw new Error("routine store: held row lost");
        }
        return { routine: routineOf(moved), run };
      }),

    pause: (routineId, reason) =>
      moveRoutine(routineId, "paused", sql`paused_reason = ${reason}`),

    resume: (routineId, nextRunAt) =>
      moveRoutine(
        routineId,
        "on",
        sql`paused_reason = NULL,
          next_run_at = ${instant(nextRunAt)}::timestamptz,
          consecutive_misses = 0`,
      ),

    remove: (routineId) =>
      moveRoutine(
        routineId,
        "deleted",
        sql`paused_reason = NULL, deleted_at = now()`,
      ),

    async attachRunSession(runId, session) {
      const [row] = rowsOf<RunRow>(
        await db.execute(sql`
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
      return runOf(row);
    },

    finishRun: (runId, state) =>
      db.transaction(async (tx) => {
        const [row] = rowsOf<RunRow>(
          await tx.execute(sql`
            UPDATE routine_runs SET state = ${state}, ended_at = now()
            WHERE id = ${runId}::uuid
              AND state = ANY(${textArrayLiteral(RUN_MOVES[state])})
            RETURNING *`),
        );
        if (row === undefined) {
          throw new RoutineTransitionRefusedError("run", runId, state);
        }
        await tx.execute(sql`
          UPDATE routines
          SET consecutive_misses = ${
            state === "ended" ? sql`0` : sql`consecutive_misses + 1`
          }
          WHERE id = ${row.routine_id}::uuid`);
        return runOf(row);
      }),

    async runs(routineId) {
      return rowsOf<RunRow>(
        await db.execute(sql`
          SELECT * FROM routine_runs
          WHERE routine_id = ${routineId}::uuid
          ORDER BY scheduled_at DESC`),
      ).map(runOf);
    },
  };
}
