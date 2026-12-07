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
  yieldReturnWaits,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  ne,
  notExists,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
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

const lastLaunch = alias(workerLaunches, "last_launch");

/**
 * Whether the session waits to carry on a long turn that gave its slot up:
 * one of its queued turns (or, given `unfinished`, one not yet ended) was
 * carried from a turn that ended `slot_yielded` and was long work as it
 * stopped (it ran `turnSec`, or the session ran long). A person who stops
 * that turn ends it. Not while its last launch is marked for giving its
 * slot back for room (`gaveSlotBackForRoom`; a held launch never is): a
 * place kept for it would go to a launch that likely waits for the same
 * room again, so it is in line as any other session meanwhile.
 */
function carriesYieldedTurn(
  sessionId: AnyPgColumn,
  times: LongWorkTimes,
  unfinished = false,
): SQL<boolean> {
  const carried = unfinished ? UNFINISHED_TURN_STATUSES : (["queued"] as const);
  return sql<boolean>`NOT COALESCE((
    SELECT ${gaveSlotBackForRoom(lastLaunch, DB_NOW)}
    FROM ${workerLaunches} ${lastLaunch}
    WHERE ${lastLaunch.sessionId} = ${sessionId}
    ORDER BY ${lastLaunch.generation} DESC
    LIMIT 1), false) AND EXISTS (
    SELECT 1 FROM ${turns} carried_turn
    JOIN ${turns} yielded_turn
      ON yielded_turn.session_id = carried_turn.session_id
      AND yielded_turn.sequence::text
        = carried_turn.requester_auth #>> '{carried_from,turn}'
    WHERE carried_turn.session_id = ${sessionId}
      AND carried_turn.status IN (${sql.join(
        carried.map((status) => sql`${status}`),
        sql`, `,
      )})
      AND yielded_turn.terminal_reason = ${TURN_SLOT_YIELDED_REASON}
      AND (yielded_turn.ended_at - yielded_turn.started_at
          >= ${times.turnSec}::double precision * interval '1 second'
        OR ${sessionRanLong(sessionId, times)})
  )`;
}

/**
 * Whether the slot the session last gave back (`lineEntries`' `gave_back`)
 * was given up by a turn that yielded and that a queued turn carries on: the
 * turn ran in that execution. A launch after it, as a restore that failed
 * and backed off, gave the slot back some other way.
 */
function gaveSlotByYield(sessionId: AnyPgColumn): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${turns} carried_turn
    JOIN ${turns} yielded_turn
      ON yielded_turn.session_id = carried_turn.session_id
      AND yielded_turn.sequence::text
        = carried_turn.requester_auth #>> '{carried_from,turn}'
    JOIN ${attempts} yield_attempt ON yield_attempt.id = yielded_turn.attempt_id
    WHERE carried_turn.session_id = ${sessionId}
      AND carried_turn.status = 'queued'
      AND yielded_turn.terminal_reason = ${TURN_SLOT_YIELDED_REASON}
      AND yield_attempt.execution_id = gave_back.execution_id
  )`;
}

/**
 * Whether the first unfinished turn of the session is one a person sent:
 * its slot is then short work by the session's day, and long only once a
 * turn of it is open `turnSec`.
 */
function runsPersonTurn(sessionId: AnyPgColumn): SQL<boolean> {
  return sql<boolean>`COALESCE((
    SELECT ${turns.sentByPerson} FROM ${turns}
    WHERE ${turns.sessionId} = ${sessionId}
      AND ${inArray(turns.status, [...UNFINISHED_TURN_STATUSES])}
    ORDER BY ${turns.sequence}
    LIMIT 1
  ), false)`;
}

/**
 * Long work the long share counts. Held slots that are long work: a turn of
 * the session open `turnSec`, the session ran long and runs no turn a
 * person sent first (`runsPersonTurn`), or a turn not yet ended carries on
 * a long turn that yielded (it runs anew, so neither of the others may hold
 * for it when the yield time is short, nor when a person's turn runs first
 * in its slot). And the sessions in
 * line (`waiting`, the condition on `unassigned_sessions` ⋈ `sessions`)
 * that carry on a long turn that yielded: a turn that yields keeps its
 * place in the share until it is back, so a yield neither empties the share
 * nor widens it. A scheduler pass reads it and a reservation counts it
 * again under its lock. `held` is the held slots alone.
 */
async function longWorkCounted(
  db: Database,
  times: LongWorkTimes,
  waiting: SQL,
): Promise<{ held: number; counted: number }> {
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
        ) OR (${sessionRanLong(workerLaunches.sessionId, times)}
          AND NOT ${runsPersonTurn(workerLaunches.sessionId)})
          OR ${carriesYieldedTurn(workerLaunches.sessionId, times, true)})`,
      ),
    );
  const [away] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(unassignedSessions)
    .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
    .where(and(waiting, carriesYieldedTurn(sessions.id, times)));
  const heldCount = held?.count ?? 0;
  return { held: heldCount, counted: heldCount + (away?.count ?? 0) };
}

/**
 * Whether the long share leaves `sessionId` a long slot, judged under the
 * reservation lock as a pass's plan judges it: a session carrying on a long
 * turn that yielded is judged by the held slots and the sessions ahead of
 * it in line that carry one on too; other long work by all long work
 * counted. A session carrying one on that no long slot is left to still
 * comes back when no one else is in line (`yieldReturnWaits`), counted
 * here again.
 */
export async function longSlotLeft(
  db: Database,
  long: LongWorkTimes & { slots: number },
  budget: SessionBudget,
  sessionId: string,
): Promise<boolean> {
  const waiting = awaitingLaunch(db, budget);
  const { held, counted } = await longWorkCounted(db, long, waiting);
  const ahead = await yieldedTurnsAhead(db, long, waiting, sessionId);
  if (ahead === null) return counted < long.slots;
  if (held + ahead < long.slots) return true;
  const [others] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(unassignedSessions)
    .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
    .where(and(waiting, ne(unassignedSessions.sessionId, sessionId)));
  return !yieldReturnWaits(others?.count ?? 0);
}

/**
 * For a session in line (`waiting`, as `longWorkCounted`'s) that carries on
 * a long turn that yielded: how many such sessions are ahead of it, in the
 * order `planLaunches` keeps their places in (a yield of the last
 * `yieldEntrustMs` first, then the line). Null for any other session.
 */
async function yieldedTurnsAhead(
  db: Database,
  times: LongWorkTimes,
  waiting: SQL,
  sessionId: string,
): Promise<number | null> {
  const entries = () => lineEntries(waiting, times);
  // In milliseconds, as the scheduler's own order compares them: a tie
  // finer than that goes by session, there and here alike.
  const line = (alias: string) =>
    sql.raw(
      `date_trunc('milliseconds', GREATEST(${alias}.line_since, ${alias}.released_at))`,
    );
  // A turn that yielded within `yieldEntrustMs` is ahead of every other.
  const later = (alias: string) =>
    sql`NOT COALESCE(${sql.raw(alias)}.gave_slot_by_yield
      AND ${sql.raw(alias)}.released_at
        >= ${DB_NOW} - ${SEAT_RULES.yieldEntrustMs}::double precision * interval '1 millisecond', false)`;
  const [row] = rowsOf<{ ahead: number | string }>(
    await db.execute(sql`
      SELECT (
        SELECT count(*) FROM (${entries()}) w_ahead
        WHERE w_ahead.carries_yield
          AND (${later("w_ahead")}, ${line("w_ahead")}, w_ahead.session_id)
            < (${later("w_mine")}, ${line("w_mine")}, w_mine.session_id)
      ) AS ahead
      FROM (${entries()}) w_mine
      WHERE w_mine.session_id = ${sessionId} AND w_mine.carries_yield
    `),
  );
  return row === undefined ? null : Number(row.ahead);
}

/**
 * Each waiting session as its first queued turn has it, and when it last
 * gave a slot back; a session with no turn queued is its own owner, from
 * chat, in line since it was signalled. Columns: session_id, owner_key,
 * source_key, line_since, released_at, returned_for_room, and long_work and
 * carries_yield when `longWork` is given. `eligible` is the condition on
 * `unassigned_sessions` ⋈ `sessions` that says which sessions may launch. A
 * first queued turn a person sent waits as short work however long the
 * session ran: the turns behind it run after it, and its slot is judged
 * again at its end.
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
      (NOT COALESCE(head.sent_by_person, false)
        AND ${sessionRanLong(sessions.id, longWork)}) AS long_work,
      ${carriesYieldedTurn(sessions.id, longWork)} AS carries_yield,
      ${gaveSlotByYield(sessions.id)} AS gave_slot_by_yield`
      }
    FROM ${unassignedSessions}
    JOIN ${sessions} ON ${sessions.id} = ${unassignedSessions.sessionId}
    LEFT JOIN LATERAL (
      SELECT ${turnQueueRead.owner} AS owner_key,
        ${turnQueueRead.source} AS source_key,
        ${turnQueueRead.since} AS line_since,
        ${turns.sentByPerson} AS sent_by_person
      FROM ${turns}
      WHERE ${turns.sessionId} = ${sessions.id}
        AND ${turns.status} = 'queued'
      ORDER BY ${turns.sequence}
      LIMIT 1
    ) head ON true
    LEFT JOIN LATERAL (
      SELECT ${workerLaunches.slotReleasedAt} AS released_at,
        ${gaveSlotBackForRoom(workerLaunches, DB_NOW)} AS returned_for_room,
        ${executions.id} AS execution_id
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
  longHeld: number;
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
    carries_yield: boolean;
    gave_slot_by_yield: boolean;
    line_rank: number | string;
  }>(
    await db.execute(sql`
      SELECT session_id, owner_key, source_key, line_since, released_at,
        returned_for_room, long_work, carries_yield, gave_slot_by_yield,
        line_rank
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
      ...(row.carries_yield === true ? { carriesYield: true } : {}),
      ...(row.gave_slot_by_yield === true ? { gaveSlotByYield: true } : {}),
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
  const long = await longWorkCounted(db, longWork, input.eligible);
  return {
    waiting,
    owners: ownerRows.map((row) => ({
      owner: row.owner_key,
      running: running.get(row.owner_key) ?? 0,
      releasedAt: date(row.released_at),
      lastSource: row.last_source,
    })),
    truncated: waitingRows.length > waiting.length,
    longRunning: long.counted,
    longHeld: long.held,
  };
}
