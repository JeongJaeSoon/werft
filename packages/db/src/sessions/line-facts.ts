import {
  parseSessionId,
  TURN_RAN_LONG_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
  TURN_WORKER_DRAINED_REASON,
  UNFINISHED_TURN_STATUSES,
  WOKEN_REQUESTER_METHODS,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import {
  BOT_STARTED_REQUESTER_KIND,
  type LongWorkTimes,
  lineOrderOf,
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
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { launchable } from "./launch-gate.ts";
import {
  personWaitsOnTurn,
  routineAsksForSeat,
  turnQueueRead,
} from "./queue-keys.ts";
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
 * Whether the session's work is long: its last turn that ran ran `turnSec`,
 * and ended within the window. A turn that timed out before its engine had
 * any input ran nothing, so the turn before it tells. A turn's end and the
 * line read this one condition, so a slot given back as long work is not
 * taken again by its session as short work.
 */
export function workRanLong(
  sessionId: AnyPgColumn | string,
  times: LongWorkTimes,
): SQL<boolean> {
  return sql<boolean>`COALESCE((
    SELECT ${turns.endedAt} - ${turns.startedAt}
        >= ${times.turnSec}::double precision * interval '1 second'
      AND ${turns.endedAt} > ${DB_NOW}
        - ${SEAT_RULES.longWorkWindowSec}::double precision * interval '1 second'
    FROM ${turns}
    WHERE ${turns.sessionId} = ${sessionId}
      AND ${turns.startedAt} IS NOT NULL
      AND ${turns.endedAt} IS NOT NULL
      AND ${turns.terminalReason} IS DISTINCT FROM ${TURN_TIMEOUT_BEFORE_INPUT_REASON}
    ORDER BY ${turns.sequence} DESC
    LIMIT 1), false)`;
}

const lastLaunch = alias(workerLaunches, "last_launch");

/**
 * Whether the session waits to carry on a long turn that gave its slot up:
 * one of its queued turns was carried from a turn that was long work as it
 * stopped (it ran `turnSec`) and ended `slot_yielded` or `worker_drained` (its
 * worker left), or ended `ran_long`
 * on a launch the scheduler asked to drain for its replacement, whose worker
 * went at that boundary rather than carry the turn on. A `ran_long` turn
 * whose worker gave its slot back at the turn's end on its own wrote no
 * drain on its launch, and waits as other long work does. A person who
 * stops that turn ends it. Any queued turn of it counts,
 * not its first alone: a person's turn queued before the yield runs ahead of
 * the carried one, and the session is still one coming back. Not while its
 * last launch is marked for giving its slot back for room
 * (`gaveSlotBackForRoom`): it is in line as any other session meanwhile.
 */
function carriesYieldedTurn(
  sessionId: AnyPgColumn,
  times: LongWorkTimes,
): SQL<boolean> {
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
      AND carried_turn.status = 'queued'
      AND yielded_turn.ended_at - yielded_turn.started_at
        >= ${times.turnSec}::double precision * interval '1 second'
      AND (yielded_turn.terminal_reason IN (
          ${TURN_SLOT_YIELDED_REASON}, ${TURN_WORKER_DRAINED_REASON})
        OR (yielded_turn.terminal_reason = ${TURN_RAN_LONG_REASON}
          AND EXISTS (
            SELECT 1 FROM ${attempts} drained_attempt
            JOIN ${workerLaunches} drained_launch
              ON drained_launch.execution_id = drained_attempt.execution_id
              AND drained_launch.generation
                = drained_attempt.execution_generation
            WHERE drained_attempt.id = yielded_turn.attempt_id
              AND drained_launch.drain_requested_at IS NOT NULL)))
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
 * Each waiting session as its first queued turn has it, and when it last
 * gave a slot back; a session with no turn queued is its own owner, from
 * chat, in line since it was signalled. Columns: session_id, owner_key,
 * source_key, line_since, released_at, returned_for_room, and long_work,
 * carries_yield, gave_slot_by_yield and person_waits when `longWork` is
 * given; person_waits is false unless `awaited`. A person waits on the
 * session when any of its queued turns is one
 * they wait on (`personWaitsOnTurn`), not only its first: a routine's turn
 * queued ahead of theirs runs first, and it is still the seat they wait
 * for. `eligible` is the condition on
 * `unassigned_sessions` ⋈ `sessions` that says which sessions may launch. A
 * first queued turn a person sent waits as short work however long the
 * session ran: the turns behind it run after it, and its slot is judged
 * again at its end. A first queued turn a bot or a wait started waits as
 * long work however short the session ran: no person waits on it. A
 * session coming
 * back to carry a yielded turn on stands
 * with the sessions coming back even when its first queued turn is a
 * person's.
 */
export function lineEntries(
  eligible: SQL,
  longWork?: LongWorkTimes,
  awaited = false,
): SQL {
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
        AND (${workRanLong(sessions.id, longWork)}
          OR COALESCE(head.requester_kind = ${BOT_STARTED_REQUESTER_KIND},
            false)
          OR COALESCE(head.requester_method
            IN (${sqlLiterals(WOKEN_REQUESTER_METHODS)}), false))) AS long_work,
      ${carriesYieldedTurn(sessions.id, longWork)} AS carries_yield,
      ${gaveSlotByYield(sessions.id)} AS gave_slot_by_yield,
      ${
        awaited
          ? sql`EXISTS (
        SELECT 1 FROM ${turns}
        WHERE ${turns.sessionId} = ${sessions.id}
          AND ${turns.status} = 'queued'
          AND ${personWaitsOnTurn})`
          : sql`false`
      } AS person_waits,
      ${
        awaited
          ? sql`EXISTS (
        SELECT 1 FROM ${turns}
        WHERE ${turns.sessionId} = ${sessions.id}
          AND ${turns.status} = 'queued'
          AND ${routineAsksForSeat()})`
          : sql`false`
      } AS routine_waits`
      }
    FROM ${unassignedSessions}
    JOIN ${sessions} ON ${sessions.id} = ${unassignedSessions.sessionId}
    LEFT JOIN LATERAL (
      SELECT ${turnQueueRead.owner} AS owner_key,
        ${turnQueueRead.source} AS source_key,
        ${turnQueueRead.since} AS line_since,
        ${turns.sentByPerson} AS sent_by_person,
        ${turns.requesterKind} AS requester_kind,
        ${turns.requesterAuth} ->> 'method' AS requester_method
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
 * `lineOrderOf` of a line entry's `long_work`, `carries_yield` and
 * `returned_for_room` (null when it never launched), written out as its
 * truth table: the sessions a read keeps are the ones `planLaunches` picks
 * first, by the same answer.
 */
export const LINE_ORDER = sql.raw(
  `CASE ${[true, false]
    .flatMap((long) =>
      [true, false].flatMap((carriesYield) =>
        [true, false].map(
          (returnedForRoom) =>
            `WHEN long_work = ${long} AND carries_yield = ${carriesYield} AND COALESCE(returned_for_room, false) = ${returnedForRoom} THEN ${lineOrderOf({ long, carriesYield, returnedForRoom })}`,
        ),
      ),
    )
    .join(" ")} END`,
);

/**
 * `yieldedJustNow` of a line entry, on the storage clock: `planLaunches`
 * keeps a seat for each such session in line, read or not.
 */
const YIELDED_JUST_NOW = sql`(carries_yield AND gave_slot_by_yield
  AND released_at >= ${DB_NOW}
    - ${SEAT_RULES.yieldEntrustMs}::double precision * interval '1 millisecond')`;

/**
 * What the line is ordered by, read and not judged: the order is
 * `planLaunches`'s. `eligible` is the condition on `unassigned_sessions` ⋈
 * `sessions` that says which sessions may launch at all. `entrusted` is
 * `entrustedSeats` of the whole line, not of `waiting`: a session that just
 * yielded stands behind its owner's short sessions, past what is read.
 */
export async function readLineFacts(
  db: Database,
  input: {
    limit: number;
    excluding: readonly string[];
    eligible: SQL;
    /** Left out, `SEAT_RULES`'s. */
    longWork?: LongWorkTimes | undefined;
    /**
     * The seats `planLaunches` keeps for a person (`personFirst`), or the
     * sessions a person waits on that a caller needs however far back they
     * stand: with any, the sessions such a seat goes to are read past
     * `limit` too, as far as `limit` of them and never fewer than this.
     * Left out, none, and no session is marked as one a person waits on.
     */
    personFirst?: number;
  },
): Promise<{
  waiting: WaitingSession[];
  owners: OwnerFacts[];
  truncated: boolean;
  entrusted: number;
}> {
  const { limit, excluding } = input;
  const personFirst = input.personFirst ?? 0;
  // With no such seat, every scheduler pass skips looking for a person in
  // each session's queued turns.
  const awaited = personFirst > 0;
  // Whom `planLaunches` gives a person's seat (`aheadFor`): a session a
  // person waits on, or one in line `personSeatOpensAfterMs`. One that just
  // gave its slot back for room takes none, so it holds none of the places
  // read for them.
  const personSeat = sql`((person_waits OR waited_ms >= ${SEAT_RULES.personSeatOpensAfterMs}) AND NOT COALESCE(returned_for_room, false))`;
  // A seat takes the first of an owner's source left, and fewer seats than
  // `limit` came before it, entrusted ones included: the store is not told
  // how many of those there are, and need not be.
  const personDepth = Math.max(limit, personFirst);
  const longWork = input.longWork ?? { turnSec: SEAT_RULES.longTurnSec };
  // Only the first `limit` of each owner's source are read, and one more to
  // tell that there are more: in `planLaunches`'s order, so work it takes
  // later, ahead in line, does not keep work it takes first unread. The
  // sessions a person's seat goes to are read `personDepth` deep however
  // far back in that order they stand, those a person waits on counted
  // apart from those only long in line: neither keeps the other unread.
  const waitingRows = rowsOf<{
    session_id: string;
    owner_key: QueueOwnerKey;
    source_key: QueueSourceKey;
    line_since: Date | string;
    released_at: Date | string | null;
    waited_ms: number | string;
    returned_for_room: boolean | null;
    long_work: boolean;
    carries_yield: boolean;
    gave_slot_by_yield: boolean;
    person_waits: boolean;
    routine_waits: boolean;
    line_rank: number | string;
    person_seat: boolean;
    person_rank: number | string;
    entrusted: number | string;
  }>(
    await db.execute(sql`
      SELECT session_id, owner_key, source_key, line_since, released_at,
        waited_ms, returned_for_room, long_work, carries_yield,
        gave_slot_by_yield, person_waits, routine_waits, line_rank, person_seat,
        person_rank, entrusted
      FROM (
        SELECT w_line.*,
          count(*) FILTER (WHERE ${YIELDED_JUST_NOW}) OVER () AS entrusted,
          row_number() OVER (
          PARTITION BY owner_key, source_key
          ORDER BY ${LINE_ORDER},
            GREATEST(line_since, released_at), session_id
        ) AS line_rank, ${
          awaited
            ? sql`${personSeat} AS person_seat, row_number() OVER (
          PARTITION BY owner_key, source_key, ${personSeat}, person_waits
          ORDER BY ${LINE_ORDER},
            GREATEST(line_since, released_at), session_id
        )`
            : sql`false AS person_seat, NULL`
        } AS person_rank
        FROM (
          SELECT entry.*, extract(epoch from ${DB_NOW}
            - GREATEST(line_since, released_at)) * 1000 AS waited_ms
          FROM (${lineEntries(
            and(
              input.eligible,
              excluding.length === 0
                ? undefined
                : notInArray(unassignedSessions.sessionId, [...excluding]),
            ) as SQL,
            longWork,
            awaited,
          )}) entry
        ) w_line
      ) ranked_line
      WHERE line_rank <= ${limit + 1}${
        awaited
          ? sql`
        OR (person_seat AND person_rank <= ${personDepth})`
          : sql``
      }
    `),
  );
  const waiting = waitingRows
    .filter(
      (row) =>
        Number(row.line_rank) <= limit ||
        (row.person_seat === true && Number(row.person_rank) <= personDepth),
    )
    .map((row) => ({
      sessionId: parseSessionId(row.session_id),
      owner: row.owner_key,
      source: row.source_key,
      since: new Date(row.line_since),
      releasedAt: date(row.released_at),
      waitedMs: Number(row.waited_ms),
      long: row.long_work === true,
      returnedForRoom: row.returned_for_room === true,
      ...(row.carries_yield === true ? { carriesYield: true } : {}),
      ...(row.gave_slot_by_yield === true ? { gaveSlotByYield: true } : {}),
      ...(row.person_waits === true ? { awaitedByPerson: true } : {}),
      ...(row.routine_waits === true ? { awaitedByRoutine: true } : {}),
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
    truncated: waitingRows.some((row) => Number(row.line_rank) > limit),
    // The same on every row; a line with any session has a row read.
    entrusted: Number(waitingRows[0]?.entrusted ?? 0),
  };
}
