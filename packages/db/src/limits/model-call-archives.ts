import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  achievementJudgmentExchanges,
  budgetReservations,
  conversationCalls,
  modelCallAddedDays,
  modelCallArchives,
  modelCalls,
  providerExchanges,
  workspaces,
} from "../schema.ts";
import {
  type ArchiveObjectStore,
  storeArchiveLines,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Old model calls moved to the checkpoint bucket, a workspace and a day (UTC)
 * at a time, under `model-call-archive/<workspace id>/<day>/`: outside the
 * `sessions/<id>/` prefix a worker's object route is confined to, and outside
 * what the checkpoint collector lists. What tells the day's figures stays:
 * a day is moved only once those are written and were counted again.
 */
export const MODEL_CALL_ARCHIVE_PREFIX = "model-call-archive/";

/** The newest days, which the console's periods read, are never moved. */
export const MODEL_CALL_KEEP_DAYS = 30;

/** A day has as many parts as it needs; a reader holds one at a time. */
export const MODEL_CALLS_A_PART = 5_000;

/** A call `c` nothing will write to or be settled by any more. */
const SETTLED = sql`NOT EXISTS (SELECT 1 FROM ${providerExchanges} x
    WHERE x.exchange_id = c.exchange_id AND x.released_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM ${achievementJudgmentExchanges} x
    WHERE x.exchange_id = c.exchange_id AND x.released_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM ${budgetReservations} b
    WHERE b.call_id = c.exchange_id AND b.state = 'reserved')
  AND NOT EXISTS (SELECT 1 FROM ${conversationCalls} t
    LEFT JOIN ${budgetReservations} b ON b.call_id = t.id::text
    WHERE t.exchange_id = c.exchange_id
      AND (t.state = 'in_flight' OR b.state = 'reserved'))`;

type Day = { workspaceId: string; day: string };

const movable = ({ workspaceId, day }: Day): SQL =>
  sql`c.workspace_id = ${workspaceId}::uuid
    AND c.ended_at >= ${day}::date::timestamp AT TIME ZONE 'UTC'
    AND c.ended_at < (${day}::date + 1)::timestamp AT TIME ZONE 'UTC'
    AND ${SETTLED}`;

// The row as stored: PostgreSQL's own text of it keeps the microseconds.
const LINE = sql`row_to_json(c)::text`;

/** Days old enough, their figures checked, that still have calls, oldest first. */
const daysToMove = async (db: Database, afterDays: number): Promise<Day[]> =>
  rowsOf<Day>(
    await db.execute(sql`
      SELECT w.id::text AS "workspaceId", d.day::text AS day
      FROM ${modelCallAddedDays} d CROSS JOIN ${workspaces} w
      WHERE d.checked AND d.day < ((clock_timestamp()
          - make_interval(days => ${Math.max(afterDays, MODEL_CALL_KEEP_DAYS)}::int))
        AT TIME ZONE 'UTC')::date
        AND EXISTS (SELECT 1 FROM ${modelCalls} c WHERE c.workspace_id = w.id
          AND c.ended_at >= d.day::timestamp AT TIME ZONE 'UTC'
          AND c.ended_at < (d.day + 1)::timestamp AT TIME ZONE 'UTC')
      ORDER BY d.day, w.id`),
  );

type Call = { id: string; at: string; line: string };

/**
 * Records the part and deletes its rows in one transaction; throws, so that
 * neither happens, unless the rows deleted are the ones archived.
 */
const record = (
  db: Database,
  of: Day,
  calls: readonly Call[],
  object: Awaited<ReturnType<typeof storeArchiveLines>>,
) =>
  db.transaction(async (tx) => {
    const ids = calls.map(({ id }) => id);
    const deleted = rowsOf<{ line: string }>(
      await tx.execute(sql`DELETE FROM ${modelCalls} c
        WHERE ${movable(of)} AND c.exchange_id = ANY(${sql.param(ids)}::text[])
        RETURNING ${LINE} AS line`),
    );
    const lines = new Set(calls.map(({ line }) => line));
    if (
      deleted.length !== calls.length ||
      deleted.some(({ line }) => !lines.has(line))
    ) {
      throw new Error(
        `Model calls of ${of.day} changed while they were archived`,
      );
    }
    const named = new Set(
      calls.flatMap(({ line }) => {
        const call = JSON.parse(line) as Record<string, string | null>;
        return [call.session_id, call.conversation_id, call.agent_id].flatMap(
          (id) => id ?? [],
        );
      }),
    );
    await tx.execute(sql`INSERT INTO ${modelCallArchives}
        (workspace_id, day, part, object_key, version_id, sha256, call_count,
         bytes, first_ended_at, last_ended_at, named_ids)
      SELECT ${of.workspaceId}::uuid, ${of.day}::date, COALESCE(max(part), 0) + 1,
        ${object.objectKey}, ${object.versionId}, ${object.sha256},
        ${object.count}::integer, ${object.bytes}::bigint,
        ${calls[0]?.at}::timestamptz, ${calls.at(-1)?.at}::timestamptz,
        ${sql.param([...named])}::uuid[]
      FROM ${modelCallArchives}
      WHERE workspace_id = ${of.workspaceId}::uuid AND day = ${of.day}::date`);
  });

type Moved = { calls: number; bytes: number; parts: number };

async function moveDay(
  db: Database,
  store: ArchiveObjectStore,
  of: Day,
): Promise<Moved> {
  const moved = { calls: 0, bytes: 0, parts: 0 };
  for (;;) {
    const calls = rowsOf<Call>(
      await db.execute(sql`SELECT c.exchange_id AS id, c.ended_at::text AS at,
          ${LINE} AS line
        FROM ${modelCalls} c WHERE ${movable(of)}
        ORDER BY c.ended_at, c.exchange_id LIMIT ${MODEL_CALLS_A_PART}`),
    );
    if (calls.length === 0) return moved;
    const object = await storeArchiveLines(
      store,
      `${MODEL_CALL_ARCHIVE_PREFIX}${of.workspaceId}/${of.day}/calls`,
      calls.map(({ line }) => line),
    );
    await record(db, of, calls, object);
    moved.calls += object.count;
    moved.bytes += object.bytes;
    moved.parts += 1;
  }
}

async function planDay(db: Database, of: Day): Promise<Moved> {
  const [row] = rowsOf<{ calls: string; bytes: string }>(
    await db.execute(sql`SELECT count(*) AS calls,
        COALESCE(sum(octet_length(${LINE}) + 1), 0) AS bytes
      FROM ${modelCalls} c WHERE ${movable(of)}`),
  );
  return { calls: Number(row?.calls), bytes: Number(row?.bytes), parts: 0 };
}

export type ModelCallArchiveTotals = Moved & {
  days: number;
  failed: number;
  /** Why the pass stopped before a day, the rest left for a later one. */
  waiting?: string;
};

/**
 * One pass over every day older than `afterDays`, 30 at the least; none when
 * it is 0. A dry run counts what would move, uncompressed, and changes
 * nothing. A day that fails keeps every call no part has, and the pass goes
 * on to the next. A call not settled yet stays, and a later pass moves it in
 * a part of its own. `unread` (movedCallsUnread) is asked before each day,
 * and a reason, or a check that fails, ends the pass there.
 */
export async function archiveModelCalls(
  db: Database,
  store: ArchiveObjectStore,
  options: {
    afterDays: number;
    dryRun: boolean;
    unread: () => Promise<string | undefined>;
    onDay?: (day: Day, result: Moved | { error: unknown }) => void;
  },
): Promise<ModelCallArchiveTotals> {
  const totals = { days: 0, calls: 0, bytes: 0, parts: 0, failed: 0 };
  if (options.afterDays <= 0) return totals;
  for (const day of await daysToMove(db, options.afterDays)) {
    const waiting = await options.unread();
    if (waiting !== undefined) return { ...totals, waiting };
    try {
      const moved = options.dryRun
        ? await planDay(db, day)
        : await moveDay(db, store, day);
      options.onDay?.(day, moved);
      if (moved.calls === 0) continue;
      totals.days += 1;
      totals.calls += moved.calls;
      totals.bytes += moved.bytes;
      totals.parts += moved.parts;
    } catch (error) {
      options.onDay?.(day, { error });
      totals.failed += 1;
    }
  }
  return totals;
}
