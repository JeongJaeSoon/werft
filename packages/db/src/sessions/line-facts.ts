import {
  parseSessionId,
  TURN_SLOT_YIELDED_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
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
 * Whether the session waits to carry on a turn that gave its slot up: one
 * of its queued turns was carried from a turn that ended `slot_yielded`. A
 * person who stops that turn ends it. With `asLongWork`, only when the turn
 * was long work as it stopped: it ran `turnSec`, or the session ran long.
 */
function carriesYieldedTurn(
  sessionId: AnyPgColumn,
  asLongWork?: LongWorkTimes,
): SQL<boolean> {
  const wasLong =
    asLongWork === undefined
      ? sql``
      : sql`AND (yielded_turn.ended_at - yielded_turn.started_at
            >= ${asLongWork.turnSec}::double precision * interval '1 second'
          OR ${sessionRanLong(sessionId, asLongWork)})`;
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${turns} carried_turn
    JOIN ${turns} yielded_turn
      ON yielded_turn.session_id = carried_turn.session_id
      AND yielded_turn.sequence::text
        = carried_turn.requester_auth #>> '{carried_from,turn}'
    WHERE carried_turn.session_id = ${sessionId}
      AND carried_turn.status = 'queued'
      AND yielded_turn.terminal_reason = ${TURN_SLOT_YIELDED_REASON}
      ${wasLong}
  )`;
}

/**
 * Long work the long share counts. Held slots that are long work: a turn of
 * the session open `turnSec`, or the session ran long. And the sessions in
 * line (`waiting`, the condition on `unassigned_sessions` ⋈ `sessions`)
 * that carry on a long turn that yielded: a turn that yields keeps its
 * place in the share until it is back, so a yield neither empties the share
 * nor widens it. A scheduler pass reads it and a reservation counts it
 * again under its lock.
 */
export async function longWorkCounted(
  db: Database,
  times: LongWorkTimes,
  waiting: SQL,
): Promise<number> {
  const [held] = await db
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
  const [away] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(unassignedSessions)
    .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
    .where(and(waiting, carriesYieldedTurn(sessions.id, times)));
  return (held?.count ?? 0) + (away?.count ?? 0);
}

/**
 * Each waiting session as its first queued turn has it, and when it last
 * gave a slot back; a session with no turn queued is its own owner, from
 * chat, in line since it was signalled. Columns: session_id, owner_key,
 * source_key, line_since, released_at, and long_work and carries_yield when
 * `longWork` is given. `eligible` is the condition on `unassigned_sessions`
 * ⋈ `sessions` that says which sessions may launch.
 */
export function lineEntries(eligible: SQL, longWork?: LongWorkTimes): SQL {
  return sql`
    SELECT ${unassignedSessions.sessionId} AS session_id,
      COALESCE(head.owner_key, 'session:' || ${sessions.id}) AS owner_key,
      COALESCE(head.source_key, 'chat') AS source_key,
      COALESCE(head.line_since, ${unassignedSessions.signaledAt})
        AS line_since,
      gave_back.released_at${
        longWork === undefined
          ? sql``
          : sql`,
      ${sessionRanLong(sessions.id, longWork)} AS long_work,
      ${carriesYieldedTurn(sessions.id)} AS carries_yield`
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
      SELECT ${workerLaunches.slotReleasedAt} AS released_at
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
    long_work: boolean;
    carries_yield: boolean;
    line_rank: number | string;
  }>(
    await db.execute(sql`
      SELECT session_id, owner_key, source_key, line_since, released_at,
        long_work, carries_yield, line_rank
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
      ...(row.carries_yield === true ? { carriesYield: true } : {}),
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
    longRunning: await longWorkCounted(db, longWork, input.eligible),
  };
}
