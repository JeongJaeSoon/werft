import type {
  ModelCallFilter,
  ModelCallNumber,
  ModelCallPeriod,
  ModelCallReader,
  ModelCallRow,
  ModelCallRows,
  ModelCallSort,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { encodeModelCallCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  besideLost,
  type CallPart,
  isLost,
  type Moved,
  type PartLines,
  partsInPeriod,
  partsOfTurns,
  recordset,
  type Shelf,
  shelvesOf,
  withParts,
} from "./model-call-parts.ts";
import { inPeriod, inReach } from "./model-call-reach.ts";
import {
  keptBy,
  type ModelCallAfter,
  numbered,
  placedAfter,
  SHELF_COLUMNS,
  SORTED,
} from "./model-call-reads.ts";

const DAY_MS = 86_400_000;

/** `rows` were asked for with one more than the page holds. */
export function pageOf(
  rows: ModelCallRow[],
  sort: ModelCallSort,
  limit: number,
): ModelCallRows {
  const last = rows[limit - 1];
  const at = last?.[SORTED[sort].of];
  if (rows.length <= limit || last === undefined || at == null) {
    return { rows, next: null };
  }
  return {
    rows: rows.slice(0, limit),
    next: encodeModelCallCursor({ sort, at, id: last.exchangeId }),
  };
}

/**
 * In the order of the database: a call's times are text it wrote, of one
 * offset, which sorts as they do.
 */
const compare = (sort: ModelCallSort) => {
  const { of } = SORTED[sort];
  return (a: ModelCallRow, b: ModelCallRow) => {
    const [one, other] = [a[of] ?? "", b[of] ?? ""];
    if (one !== other) return one < other ? -1 : 1;
    return a.exchangeId < b.exchangeId ? -1 : 1;
  };
};

const columnsOf = (where: SQL, from: SQL, order: SQL, limit: number) =>
  sql`SELECT ${SHELF_COLUMNS} FROM ${from} WHERE ${where} ${order} LIMIT ${limit}`;

/**
 * The parts one page or chunk reads before it goes on in the next: about a
 * day of a million calls. What it did not look through is never told as
 * having nothing: the next begins there.
 */
const PARTS_A_PAGE = 200;

/**
 * The next calls of `where` by when they ended, from as few shelves as hold
 * them. A page may have fewer than `limit`, or none, and another after it.
 */
export async function movedInOrder(
  { shelves }: Moved,
  where: SQL,
  {
    after,
    limit,
    oldestFirst = false,
  }: {
    after?: ModelCallAfter | undefined;
    limit: number;
    oldestFirst?: boolean;
  },
): Promise<ModelCallRows> {
  const at = after?.endedAt ?? "";
  // The one before the other: of two times or of two rows.
  const sooner = <T>(a: T, b: T) => (oldestFirst ? a < b : a > b);
  const ordered = compare("recent");
  const left = shelves
    .filter(
      ({ part }) =>
        part === null ||
        after === undefined ||
        (oldestFirst ? part.last >= at : part.first <= at),
    )
    .sort((a, b) => {
      const edge = ({ part }: Shelf) =>
        oldestFirst ? part?.first : part?.last;
      const [one, other] = [edge(a), edge(b)];
      if (one === undefined || other === undefined) {
        return one === other ? 0 : one === undefined ? -1 : 1;
      }
      return one === other ? 0 : sooner(one, other) ? -1 : 1;
    });
  const onward = oldestFirst
    ? after === undefined
      ? sql`true`
      : sql`(c.ended_at, c.exchange_id) > (${at}::timestamptz, ${after.exchangeId})`
    : placedAfter("recent", after);
  const order = oldestFirst
    ? sql`ORDER BY c.ended_at, c.exchange_id`
    : sql`ORDER BY c.ended_at DESC, c.exchange_id DESC`;
  let rows: ModelCallRow[] = [];
  for (const [nth, { part, read }] of left.entries()) {
    if (part !== null) {
      const edge = oldestFirst ? part.first : part.last;
      const last = rows[limit];
      if (last !== undefined && sooner(last.endedAt, edge)) break;
      if (nth > PARTS_A_PAGE) {
        const told = rows.filter(({ endedAt }) => sooner(endedAt, edge));
        if (told.length > limit) break;
        // No number is before a space, so the next page misses none at `at`.
        const next = { at: oldestFirst ? part.first : part.past, id: " " };
        return {
          rows: told,
          next: encodeModelCallCursor({ sort: "recent", ...next }),
        };
      }
      // A lost one ends a page of the newest: what is newer is told, and the
      // next page, which begins with it, is refused. A file is refused whole.
      const newer = rows.filter(({ endedAt }) => sooner(endedAt, edge));
      if (isLost(part) && !oldestFirst && newer.length > 0) {
        return {
          rows: newer,
          next: encodeModelCallCursor({
            sort: "recent",
            at: part.past,
            id: " ",
          }),
        };
      }
    }
    const more = await read<ModelCallRow>(
      sql`${where} AND ${onward}`,
      (calls) => columnsOf(calls.where, calls.from, order, limit + 1),
    );
    rows = [...rows, ...more]
      .sort((a, b) => (oldestFirst ? ordered(a, b) : ordered(b, a)))
      .slice(0, limit + 1);
  }
  return pageOf(rows, "recent", limit);
}

/** modelCallPage of a period with moved calls. */
export async function movedPage(
  db: Database,
  reader: ModelCallReader,
  moved: Moved,
  period: ModelCallPeriod,
  filter: ModelCallFilter,
  page: { sort: ModelCallSort; after?: ModelCallAfter; limit: number },
): Promise<ModelCallRows> {
  const { sort, after, limit } = page;
  const where = sql`${await inReach(db, reader)} AND ${inPeriod(period)}
    AND ${keptBy(db, reader, filter)}`;
  if (sort === "recent") return movedInOrder(moved, where, { after, limit });
  const ordered = compare(sort);
  let rows: ModelCallRow[] = [];
  for (const { read } of moved.shelves) {
    const more = await read<ModelCallRow>(
      sql`${where} AND ${placedAfter(sort, after)}`,
      (calls) =>
        columnsOf(
          calls.where,
          calls.from,
          sql`ORDER BY ${SORTED[sort].by} DESC, c.exchange_id DESC`,
          limit + 1,
        ),
    );
    rows = [...rows, ...more].sort((a, b) => ordered(b, a)).slice(0, limit + 1);
  }
  return pageOf(rows, sort, limit);
}

/** modelCallsNumbered of a number with moved calls. */
export async function movedNumbered(
  db: Database,
  reader: ModelCallReader,
  moved: Moved,
  of: ModelCallNumber,
  {
    period,
    ...page
  }: {
    period?: ModelCallPeriod | undefined;
    after?: ModelCallAfter;
    limit: number;
  },
): Promise<ModelCallRows> {
  const isOne =
    "agentId" in of
      ? keptBy(db, reader, { agentIds: [of.agentId] })
      : numbered(of);
  const where = sql`${await inReach(db, reader)} AND ${isOne}
    AND ${period ? inPeriod(period) : sql`true`}`;
  if (
    ("exchangeId" in of || "exchangeIdStart" in of) &&
    moved.parts.some(isLost)
  ) {
    // It is one call's: found, it is told whatever else was lost.
    const shelves = moved.shelves.filter(
      ({ part }) => part === null || !isLost(part),
    );
    const found = await movedInOrder({ ...moved, shelves }, where, page);
    if (found.rows.length > 0) return found;
  }
  return movedInOrder(moved, where, page);
}

const ofTurns = (rows: readonly ModelCallRow[]) =>
  rows.filter(
    ({ kind, turnSequence }) => kind === "session" && turnSequence !== null,
  );

const turnsOf = (rows: readonly ModelCallRow[]) =>
  recordset(
    ofTurns(rows).map((row) => ({
      id: row.exchangeId,
      session: row.sessionId,
      turn: row.turnSequence,
      at: row.endedAt,
    })),
    "id text, session uuid, turn integer, at timestamptz",
  );

/** The parts `withTurnCalls` counts `rows` in. */
export const partsOfRows = async (
  db: Database,
  reader: ModelCallReader,
  rows: readonly ModelCallRow[],
) =>
  ofTurns(rows).length === 0 ? [] : partsOfTurns(db, reader, turnsOf(rows));

/**
 * Counts, on every shelf, which of its turn's calls each of `rows` was; null
 * for one of a turn that may have calls in a lost part.
 */
export async function withTurnCalls(
  tx: Database,
  reader: ModelCallReader,
  lines: PartLines,
  rows: ModelCallRow[],
  parts: readonly CallPart[],
): Promise<ModelCallRow[]> {
  if (
    parts.length === 0 &&
    ofTurns(rows).every(({ turnCall }) => turnCall !== null)
  ) {
    return rows;
  }
  const given = turnsOf(rows);
  const { shelves } = await shelvesOf(
    tx,
    reader,
    lines,
    parts.filter((part) => !isLost(part)),
  );
  const unsure = parts.some(isLost)
    ? await besideLost(tx, reader, given, "turn")
    : new Set<string>();
  const calls = new Map<string, number>();
  for (const { read } of shelves) {
    const told = await read<{ id: string; calls: number }>(
      sql`c.session_id IN (SELECT session FROM (${given}) g)`,
      ({ from, where }) => sql`SELECT r.id, count(*)::integer AS calls
        FROM (${given}) r JOIN ${from} ON c.session_id = r.session
          AND c.kind = 'session' AND c.turn_sequence = r.turn
          AND (c.ended_at, c.exchange_id) <= (r.at, r.id)
        WHERE ${where} GROUP BY 1`,
    );
    for (const { id, calls: some } of told) {
      calls.set(id, (calls.get(id) ?? 0) + some);
    }
  }
  return rows.map((row) => ({
    ...row,
    turnCall: unsure.has(row.exchangeId)
      ? null
      : (calls.get(row.exchangeId) ?? row.turnCall),
  }));
}

/**
 * The calls about `row`: of its session, whenever they were, or of its
 * conversation, which has no end, on its day (UTC). `row` is one the reader
 * is told of. Others of its session or channel may not be: they are of no
 * count, place or row here. With some of them in a lost part, how many there
 * are is null, and so is its place when they may come before it.
 */
export async function modelCallsNear(
  db: Database,
  reader: ModelCallReader,
  lines: PartLines,
  row: ModelCallRow,
  limit: number,
): Promise<{
  calls: number | null;
  position: number | null;
  rows: ModelCallRow[];
}> {
  const since = Math.floor(new Date(row.endedAt).getTime() / DAY_MS) * DAY_MS;
  const day = { since: new Date(since), until: new Date(since + DAY_MS) };
  const ever = { since: new Date(0), until: new Date(8.64e13) };
  const { sessionId, conversationId } = row;
  const period = sessionId === null ? day : ever;
  const place = sessionId ?? conversationId ?? "";
  return withParts(
    db,
    (at) => partsInPeriod(at, reader, period, place),
    async (tx, parts) => {
      const lost = parts.filter(isLost);
      const { shelves } = await shelvesOf(
        tx,
        reader,
        lines,
        parts.filter((part) => !isLost(part)),
        place,
      );
      const read = sql`${await inReach(tx, reader)} AND ${inPeriod(period)} AND ${
        sessionId === null
          ? sql`c.conversation_id = ${conversationId}::uuid`
          : sql`c.session_id = ${sessionId}::uuid`
      }`;
      const upTo = sql`(c.ended_at, c.exchange_id) <= (${row.endedAt}::timestamptz, ${row.exchangeId})`;
      const told = { calls: 0, position: 0 };
      let about: ModelCallRow[] = [];
      for (const shelf of shelves) {
        const [count] = await shelf.read<typeof told>(
          read,
          ({ from, where }) => sql`SELECT count(*)::integer AS calls,
          (count(*) FILTER (WHERE ${upTo}))::integer AS position
        FROM ${from} WHERE ${where}`,
        );
        told.calls += count?.calls ?? 0;
        told.position += count?.position ?? 0;
        about.push(
          ...(await shelf.read<ModelCallRow>(
            read,
            ({ from, where }) => sql`
          (${columnsOf(sql`${where} AND ${upTo}`, from, sql`ORDER BY c.ended_at DESC, c.exchange_id DESC`, limit)})
          UNION ALL
          (${columnsOf(sql`${where} AND NOT ${upTo}`, from, sql`ORDER BY c.ended_at, c.exchange_id`, limit)})`,
          )),
        );
      }
      about = about.sort(compare("recent"));
      const before = Math.max(
        0,
        Math.min(told.position - 1 - Math.floor(limit / 2), told.calls - limit),
      );
      const own = about.findIndex(
        ({ exchangeId }) => exchangeId === row.exchangeId,
      );
      // `about` begins with the call of this place among all of them.
      const first = told.position - 1 - own;
      const rows = about.slice(before - first, before - first + limit);
      const turns = await partsOfRows(tx, reader, rows);
      return {
        calls: lost.length > 0 ? null : told.calls,
        position: lost.some(({ first }) => first <= row.endedAt)
          ? null
          : told.position,
        rows: await withTurnCalls(tx, reader, lines, rows, turns),
      };
    },
  );
}
