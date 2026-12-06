import { parseSessionId, UNFINISHED_TURN_STATUSES } from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import {
  type LongWorkTimes,
  type OwnerFacts,
  SEAT_RULES,
  type SessionBudget,
  type WaitingSession,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  notExists,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  executions,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { launchable } from "./launch-gate.ts";
import { turnQueueRead } from "./queue-keys.ts";
import { gaveSlotBackForRoom } from "./room-wait.ts";

const date = (value: Date | string | null) =>
  value === null ? null : new Date(value);

/**
 * The launch queue: the `unassigned_sessions` ⋈ `sessions` rows a scheduler
 * pass may launch, before its LIMIT. The platform metrics count the same
 * rows, so their queue is the one the scheduler drains, and a turn's end
 * gives its slot up to no one else.
 */
export function awaitingLaunch(db: Database, budget: SessionBudget): SQL {
  return and(
    // Budget and restore backoff included: before the LIMIT, so a backlog
    // of spent sessions cannot crowd out the ones that can still run, nor
    // sessions waiting out a restore backoff.
    launchable("queue", { budget }),
    notExists(
      db
        .select({ one: sql`1` })
        .from(workerLaunches)
        .where(
          and(
            eq(workerLaunches.sessionId, sessions.id),
            isNull(workerLaunches.slotReleasedAt),
          ),
        ),
    ),
  ) as SQL;
}

/**
 * Whether the session's turns ran `sessionSec` in the window: from
 * `started_at` to `ended_at`, an unfinished turn up to now, each cut at the
 * window's start.
 */
export function sessionRanLong(
  sessionId: AnyPgColumn | string,
  times: LongWorkTimes,
): SQL<boolean> {
  const since = sql`${DB_NOW} - ${SEAT_RULES.longSessionWindowSec}::double precision * interval '1 second'`;
  const until = sql`COALESCE(${turns.endedAt}, ${DB_NOW})`;
  return sql<boolean>`(
    SELECT COALESCE(sum(extract(epoch FROM
      ${until} - GREATEST(${turns.startedAt}, ${since}))), 0)
    FROM ${turns}
    WHERE ${turns.sessionId} = ${sessionId}
      AND ${turns.startedAt} IS NOT NULL
      AND (${turns.endedAt} IS NOT NULL
        OR ${inArray(turns.status, [...UNFINISHED_TURN_STATUSES])})
      AND ${until} > ${since}
  ) >= ${times.sessionSec}::double precision`;
}

/**
 * Held slots that are long work: a turn of the session open `turnSec`, or
 * the session ran long. A scheduler pass reads it and a reservation counts
 * it again under its lock.
 */
export async function longWorkHeld(
  db: Database,
  times: LongWorkTimes,
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(workerLaunches)
    .where(
      and(
        isNull(workerLaunches.slotReleasedAt),
        sql`(EXISTS (
          SELECT 1 FROM ${turns}
          WHERE ${turns.sessionId} = ${workerLaunches.sessionId}
            AND ${inArray(turns.status, [...UNFINISHED_TURN_STATUSES])}
            AND ${turns.startedAt}
              <= ${DB_NOW} - ${times.turnSec}::double precision * interval '1 second'
        ) OR ${sessionRanLong(workerLaunches.sessionId, times)})`,
      ),
    );
  return row?.count ?? 0;
}

/**
 * Each waiting session as its first queued turn has it, and when it last
 * gave a slot back; a session with no turn queued is its own owner, from
 * chat, in line since it was signalled. Columns: session_id, owner_key,
 * source_key, line_since, released_at, returned_for_room, and long_work
 * when `longWork` is given. `eligible` is the condition on
 * `unassigned_sessions` ⋈ `sessions` that says which sessions may launch.
 */
export function lineEntries(eligible: SQL, longWork?: LongWorkTimes): SQL {
  return sql`
    SELECT ${unassignedSessions.sessionId} AS session_id,
      COALESCE(head.owner_key, 'session:' || ${sessions.id}) AS owner_key,
      COALESCE(head.source_key, 'chat') AS source_key,
      COALESCE(head.line_since, ${unassignedSessions.signaledAt})
        AS line_since,
      gave_back.released_at, gave_back.returned_for_room${
        longWork === undefined
          ? sql``
          : sql`,
      ${sessionRanLong(sessions.id, longWork)} AS long_work`
      }
    FROM ${unassignedSessions}
    JOIN ${sessions} ON ${sessions.id} = ${unassignedSessions.sessionId}
    LEFT JOIN LATERAL (
      SELECT ${turnQueueRead.owner} AS owner_key,
        ${turnQueueRead.source} AS source_key,
        ${turnQueueRead.since} AS line_since
      FROM ${turns}
      WHERE ${turns.sessionId} = ${sessions.id}
        AND ${turns.status} = 'queued'
      ORDER BY ${turns.sequence}
      LIMIT 1
    ) head ON true
    LEFT JOIN LATERAL (
      SELECT ${workerLaunches.slotReleasedAt} AS released_at,
        ${gaveSlotBackForRoom(workerLaunches, DB_NOW)} AS returned_for_room
      FROM ${executions}
      JOIN ${workerLaunches}
        ON ${workerLaunches.executionId} = ${executions.id}
      WHERE ${executions.sessionId} = ${sessions.id}
      ORDER BY ${executions.generation} DESC
      LIMIT 1
    ) gave_back ON true
    WHERE ${eligible}`;
}

/**
 * What the line is ordered by, read and not judged: the order is
 * `planLaunches`'s. `eligible` is the condition on `unassigned_sessions` ⋈
 * `sessions` that says which sessions may launch at all.
 */
export async function readLineFacts(
  db: Database,
  input: {
    limit: number;
    excluding: readonly string[];
    eligible: SQL;
    /** Left out, `SEAT_RULES`'s. */
    longWork?: LongWorkTimes | undefined;
  },
): Promise<{
  waiting: WaitingSession[];
  owners: OwnerFacts[];
  truncated: boolean;
  longRunning: number;
}> {
  const { limit, excluding } = input;
  const longWork = input.longWork ?? {
    turnSec: SEAT_RULES.longTurnSec,
    sessionSec: SEAT_RULES.longSessionSec,
  };
  // Only the first `limit` of each owner's source are read, and one more to
  // tell that there are more.
  const waitingRows = rowsOf<{
    session_id: string;
    owner_key: QueueOwnerKey;
    source_key: QueueSourceKey;
    line_since: Date | string;
    released_at: Date | string | null;
    returned_for_room: boolean | null;
    long_work: boolean;
    line_rank: number | string;
  }>(
    await db.execute(sql`
      SELECT session_id, owner_key, source_key, line_since, released_at,
        returned_for_room, long_work, line_rank
      FROM (
        SELECT w_line.*, row_number() OVER (
          PARTITION BY owner_key, source_key
          ORDER BY GREATEST(line_since, released_at), session_id
        ) AS line_rank
        FROM (${lineEntries(
          and(
            input.eligible,
            excluding.length === 0
              ? undefined
              : notInArray(unassignedSessions.sessionId, [...excluding]),
          ) as SQL,
          longWork,
        )}) w_line
      ) ranked_line
      WHERE line_rank <= ${limit + 1}
    `),
  );
  const waiting = waitingRows
    .filter((row) => Number(row.line_rank) <= limit)
    .map((row) => ({
      sessionId: parseSessionId(row.session_id),
      owner: row.owner_key,
      source: row.source_key,
      since: new Date(row.line_since),
      releasedAt: date(row.released_at),
      long: row.long_work === true,
      returnedForRoom: row.returned_for_room === true,
    }));
  // Who runs what: a held slot is the owner's whose turn comes first on its
  // session. A worker with no turn left counts for no one.
  const runningRows = await db
    .select({
      owner: sql<QueueOwnerKey>`head.owner_key`,
      running: sql<number>`count(*)::int`,
    })
    .from(workerLaunches)
    .innerJoinLateral(
      db
        .select({ owner_key: sql`${turnQueueRead.owner}`.as("owner_key") })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, workerLaunches.sessionId),
            inArray(turns.status, [...UNFINISHED_TURN_STATUSES]),
          ),
        )
        .orderBy(asc(turns.sequence))
        .limit(1)
        .as("head"),
      sql`true`,
    )
    .where(isNull(workerLaunches.slotReleasedAt))
    .groupBy(sql`head.owner_key`);
  const running = new Map(runningRows.map((r) => [r.owner, r.running]));
  const keys = [
    ...new Set([...running.keys(), ...waiting.map((w) => w.owner)]),
  ];
  const ownerRows =
    keys.length === 0
      ? []
      : rowsOf<{
          owner_key: QueueOwnerKey;
          released_at: Date | string | null;
          last_source: QueueSourceKey | null;
        }>(
          await db.execute(sql`
            SELECT o_line.owner_key,
              (SELECT ${workerLaunches.slotReleasedAt}
                FROM ${workerLaunches}
                WHERE ${workerLaunches.queueOwner} = o_line.owner_key
                  AND ${workerLaunches.slotReleasedAt} IS NOT NULL
                ORDER BY ${workerLaunches.slotReleasedAt} DESC NULLS LAST
                LIMIT 1) AS released_at,
              (SELECT ${workerLaunches.queueSource}
                FROM ${workerLaunches}
                WHERE ${workerLaunches.queueOwner} = o_line.owner_key
                ORDER BY ${workerLaunches.slotReservedAt} DESC NULLS LAST
                LIMIT 1) AS last_source
            FROM (VALUES ${sql.join(
              keys.map((key) => sql`(${key})`),
              sql`, `,
            )}) AS o_line(owner_key)
          `),
        );
  return {
    waiting,
    owners: ownerRows.map((row) => ({
      owner: row.owner_key,
      running: running.get(row.owner_key) ?? 0,
      releasedAt: date(row.released_at),
      lastSource: row.last_source,
    })),
    truncated: waitingRows.length > waiting.length,
    longRunning: await longWorkHeld(db, longWork),
  };
}
