import {
  type ModelCallNumber,
  type ModelCallPeriod,
  type ModelCallReader,
  SessionServiceError,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { MODEL_CALL_KEEP_DAYS } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  achievementJudgments,
  achievementJudgmentUsage,
  attempts,
  conversationCalls,
  executions,
  modelCallArchives,
  modelCalls,
  providerUsage,
  turns,
} from "../schema.ts";
import {
  type ArchivedObject,
  type ArchivedObjectSource,
  createArchiveCache,
  LOST_VERSION,
  readArchiveLines,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { inTurn } from "./in-turn.ts";
import {
  askedIn,
  type Calls,
  hiddenCalls,
  oneMoment,
  planned,
  seenOnly,
  visibleOf,
} from "./model-call-reach.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** One part of a workspace's calls, its times as the database writes them. */
export type CallPart = ArchivedObject & {
  first: string;
  last: string;
  /** A microsecond after `last`. */
  past: string;
  namedIds: string[];
};

/** Reads the calls of a part, or refuses: what is missing is never told as 0. */
export type PartLines = (part: CallPart) => Promise<readonly string[]>;

/** Whether the file storage lost the part's file for good. */
export const isLost = (part: CallPart) => part.versionId === LOST_VERSION;

const lost = ({ first }: CallPart) => {
  const day = first.slice(0, 10);
  return new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    `The file storage lost the calls of ${day} that were moved to it. They cannot be brought back; the calls of other days can still be read.`,
    undefined,
    { reason_code: "archived_calls_lost", day },
  );
};

const unreadable = (cause: unknown) =>
  Object.assign(
    new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      "The calls moved to file storage could not be read",
      { afterSeconds: 5 },
      { reason_code: "archived_calls_unreadable" },
    ),
    { cause },
  );

export function createPartLines(
  source: ArchivedObjectSource | undefined,
): PartLines {
  const read = createArchiveCache(async (part: CallPart) => {
    if (source === undefined) {
      throw new Error("This process has no checkpoint object store");
    }
    const lines = await readArchiveLines(source, part);
    const bytes = lines.reduce((sum, line) => sum + line.length, 0);
    return { kept: lines, bytes };
  });
  return async (part) => {
    if (isLost(part)) throw lost(part);
    return read(part).catch((cause) => {
      throw unreadable(cause);
    });
  };
}

/** No day in the newest thirty is moved; an hour is left for the clocks. */
export const mayBeMoved = (at: Date) =>
  at.getTime() < Date.now() - MODEL_CALL_KEEP_DAYS * DAY_MS + HOUR_MS;

/** The parts `a` that `from` joins to the archive, the newest calls first. */
async function partsOf(
  db: Database,
  workspaceId: string,
  where: SQL,
  from: SQL = sql`${modelCallArchives} a`,
): Promise<CallPart[]> {
  return rowsOf<CallPart>(
    await db.execute(sql`SELECT DISTINCT ON (a.last_ended_at, a.day, a.part)
        a.object_key AS "objectKey", a.version_id AS "versionId", a.sha256,
        a.call_count AS count, a.first_ended_at::text AS first,
        a.last_ended_at::text AS last,
        (a.last_ended_at + interval '1 microsecond')::text AS past,
        a.named_ids::text[] AS "namedIds"
      FROM ${from} WHERE a.workspace_id = ${workspaceId}::uuid AND ${where}
      ORDER BY a.last_ended_at DESC, a.day DESC, a.part DESC`),
  );
}

/** The parts `a` with a call that may be of the period. */
export const overlaps = ({ since, until }: ModelCallPeriod) =>
  sql`a.last_ended_at >= ${since.toISOString()}::timestamptz
    AND a.first_ended_at < ${until.toISOString()}::timestamptz`;

/** The parts `a` with a call of this session, conversation or agent. */
export const naming = (id: SQL) => sql`a.named_ids @> ARRAY[${id}]`;

export const partsInPeriod = (
  db: Database,
  { workspaceId }: ModelCallReader,
  period: ModelCallPeriod,
  /** Only those with a call of this session, conversation or agent. */
  named?: string,
) =>
  partsOf(
    db,
    workspaceId,
    named === undefined
      ? overlaps(period)
      : sql`${overlaps(period)} AND ${naming(sql`${named}::uuid`)}`,
  );

/** `rows` beside each part `a` with calls of its turn that ended before it. */
const besideTurns = (rows: SQL) => ({
  where: sql`a.first_ended_at <= r.at
      AND a.last_ended_at >= COALESCE(t.created_at, r.at - interval '1 day')`,
  from: sql`(${rows}) r
      LEFT JOIN ${turns} t ON t.session_id = r.session AND t.sequence = r.turn
      JOIN ${modelCallArchives} a ON ${naming(sql`r.session`)}`,
});

/** The parts with calls of `rows`' turns that ended before each of them. */
export const partsOfTurns = (
  db: Database,
  { workspaceId }: ModelCallReader,
  rows: SQL,
) => {
  const { where, from } = besideTurns(rows);
  return partsOf(db, workspaceId, where, from);
};

/** `rows` beside each part `a` with calls of its session within an hour of it. */
const besideHour = (rows: SQL) => ({
  where: sql`a.first_ended_at <= r.at + interval '1 hour'
      AND a.last_ended_at >= r.at - interval '1 hour'`,
  from: sql`(${rows}) r JOIN ${modelCallArchives} a ON ${naming(sql`r.session`)}`,
});

/** The ids of `rows` that a lost part is beside: theirs may have been in it. */
export async function besideLost(
  db: Database,
  { workspaceId }: Pick<ModelCallReader, "workspaceId">,
  rows: SQL,
  by: "turn" | "hour",
): Promise<Set<string>> {
  const { where, from } = by === "turn" ? besideTurns(rows) : besideHour(rows);
  const told = rowsOf<{ id: string }>(
    await db.execute(sql`SELECT DISTINCT r.id::text AS id FROM ${from}
      WHERE a.workspace_id = ${workspaceId}::uuid
        AND a.version_id = ${LOST_VERSION} AND ${where}`),
  );
  return new Set(told.map(({ id }) => id));
}

/** The parts with calls of `rows`' `session` within an hour of `at`. */
export const partsNear = (
  db: Database,
  { workspaceId }: Pick<ModelCallReader, "workspaceId">,
  rows: SQL,
) => {
  const { where, from } = besideHour(rows);
  return partsOf(db, workspaceId, where, from);
};

/** Of `ids`, the sessions and conversations the viewer may see. */
const seenPlaces = (
  db: Database,
  reader: ModelCallReader,
  ids: readonly string[],
) =>
  visibleOf(
    db,
    reader,
    ids.map((id) => ({ session: id, conversation: id })),
    false,
  );

/**
 * The parts a number's calls may be in. A call's own number has no day in
 * it: that is told by what the call cost, written when it ended. So one with
 * no cost, and a provider's number, are found in a `period` alone. None
 * for one the reader may not see.
 */
export async function partsOfNumber(
  db: Database,
  reader: ModelCallReader,
  of: ModelCallNumber,
  period: ModelCallPeriod | undefined,
): Promise<CallPart[]> {
  if (period !== undefined) return partsInPeriod(db, reader, period);
  const { workspaceId } = reader;
  /** The parts of each `place`, about its `at` when it has one. */
  const about = async (told: SQL) => {
    const rows = rowsOf<{ at: string | null; place: string | null }>(
      await db.execute(
        sql`SELECT told.at::text AS at, told.place FROM (${told}) told`,
      ),
    );
    const places = rows.flatMap(({ place }) => (place === null ? [] : [place]));
    const seen = new Set(
      places.length === 0 ? [] : await seenPlaces(db, reader, places),
    );
    const given = rows.filter(({ place }) => place !== null && seen.has(place));
    if (given.length === 0) return [];
    return partsOf(
      db,
      workspaceId,
      sql`${naming(sql`r.place`)} AND (r.at IS NULL
        OR (a.first_ended_at <= r.at + interval '1 day'
          AND a.last_ended_at >= r.at - interval '1 day'))`,
      sql`(${recordset(given, "at timestamptz, place uuid")}) r
        JOIN ${modelCallArchives} a ON true`,
    );
  };
  const always = sql`SELECT NULL::timestamptz AS at`;
  const hidden = sql.param(await hiddenCalls(db, reader));
  const conversationCall = sql`SELECT
      COALESCE(t.ended_at, t.started_at, t.created_at) AS at,
      t.conversation_id AS place FROM ${conversationCalls} t
    WHERE t.exchange_id <> ALL(${hidden}::text[])`;
  if ("exchangeId" in of || "exchangeIdStart" in of) {
    const isIt = (id: SQL) => exchangeNumbered(id, of);
    return about(sql`SELECT u.recorded_at AS at, u.session_id AS place
        FROM ${providerUsage} u WHERE ${isIt(sql`u.exchange_id`)}
      UNION ALL SELECT g.created_at, j.session_id
        FROM ${achievementJudgmentUsage} g
        JOIN ${achievementJudgments} j ON j.id = g.judgment_id
        WHERE ${isIt(sql`g.exchange_id`)}
      UNION ALL ${conversationCall} AND ${isIt(sql`t.exchange_id`)}`);
  }
  if ("conversationTurnId" in of) {
    return about(sql`${conversationCall}
      AND t.conversation_turn_id = ${of.conversationTurnId}::uuid`);
  }
  if ("agentId" in of) {
    return reader.hiddenAgentIds.includes(of.agentId.toLowerCase())
      ? []
      : partsOf(db, workspaceId, naming(sql`${of.agentId}::uuid`));
  }
  if ("sessionId" in of) {
    return about(sql`${always}, ${of.sessionId}::uuid AS place`);
  }
  if ("attemptId" in of) {
    return about(sql`${always}, session_id AS place
      FROM ${attempts} WHERE id = ${of.attemptId}`);
  }
  if ("executionId" in of) {
    return about(sql`${always}, session_id AS place
      FROM ${executions} WHERE id = ${of.executionId}`);
  }
  return [];
}

/** The calls whose number `id` is, or begins as, what was given. */
export function exchangeNumbered(
  id: SQL,
  of: { exchangeId: string } | { exchangeIdStart: string },
): SQL {
  if ("exchangeId" in of) return sql`${id} = ${of.exchangeId}`;
  // Whole ids at both ends: their order is one in every collation.
  const start = of.exchangeIdStart;
  return sql`${id} BETWEEN ${`${start}-0000-0000-0000-000000000000`}
    AND ${`${start}-ffff-ffff-ffff-ffffffffffff`}
    AND left(${id}, 9) = ${`${start}-`}`;
}

/**
 * The table, or one part of the calls moved out of it. A statement reads
 * either by the same name, so what tells who may see a call and what a filter
 * keeps is written once. No statement reads two of them: what each tells is
 * added up here, and a whole day is never in memory.
 */
export type Shelf = {
  /** Null of the table. */
  part: CallPart | null;
  /** The rows of `statement`, given the calls of `where` the viewer may see. */
  read<Row>(where: SQL, statement: (calls: Calls) => SQL): Promise<Row[]>;
};

/** `rows` as a table expression, its `columns` as json_to_recordset has them. */
export const recordset = (rows: readonly object[], columns: string): SQL =>
  sql`SELECT * FROM json_to_recordset(${JSON.stringify(rows)}::json)
    AS given(${sql.raw(columns)})`;

export type Moved = { shelves: readonly Shelf[]; parts: readonly CallPart[] };

/**
 * The shelves of a read of one moment, `tx`: a call moved meanwhile is still
 * on the table there, and in no part listed. `holding`: a text every call
 * wanted has in it, which leaves the others out before they are read.
 */
export async function shelvesOf(
  tx: Database,
  reader: ModelCallReader,
  lines: PartLines,
  parts: readonly CallPart[],
  holding?: string,
): Promise<Moved> {
  const named = [...new Set(parts.flatMap(({ namedIds }) => namedIds))];
  const visible = new Set(
    named.length === 0
      ? []
      : await visibleOf(
          tx,
          reader,
          named.map((id) => ({ session: id, conversation: id })),
          false,
        ),
  );
  const from = sql`${modelCalls} c`;
  const table: Shelf = {
    part: null,
    read: async (where, statement) =>
      planned(
        tx,
        statement({
          from,
          where: await seenOnly(tx, reader, where, { shared: false }),
        }),
        false,
      ),
  };
  return {
    parts,
    shelves: [
      table,
      ...parts.map((part): Shelf => {
        const seen = part.namedIds.filter((id) => visible.has(id));
        return {
          part,
          async read(where, statement) {
            const all = await lines(part);
            const kept =
              holding === undefined
                ? all
                : all.filter((line) => line.includes(holding));
            const calls = {
              from,
              where: sql`${where} AND ${askedIn(seen)}`,
            };
            return planned(
              tx,
              sql`WITH ${modelCalls} AS MATERIALIZED (SELECT *
                  FROM json_populate_recordset(NULL::${modelCalls},
                    ${`[${kept.join(",")}]`}::json))
                SELECT * FROM (${statement(calls)}) told`,
              false,
            );
          },
        };
      }),
    ],
  };
}

/** A period with moved calls is read a part after another: a day at most. */
function refuseOverADay({ since, until }: ModelCallPeriod): void {
  if (until.getTime() - since.getTime() <= DAY_MS) return;
  throw new SessionServiceError(
    "BAD_REQUEST",
    "This period includes calls moved to file storage, which are read at most 24 hours at a time. Shorten the period, or list with sort=recent or export the CSV.",
    undefined,
    { reason_code: "moved_calls_over_a_day" },
  );
}

/**
 * A read of moved calls keeps its connection until it has read its last part.
 * These at once are what one screen asks, and leave the pool's other
 * connections to every other request.
 */
const movedReads = inTurn(3);

/**
 * `read` at one moment, with the parts `partsAt` finds there. Whether there
 * are any is asked first, as a read of some waits its turn before it has a
 * connection.
 */
export async function withParts<T>(
  db: Database,
  partsAt: (db: Database) => Promise<CallPart[]>,
  read: (tx: Database, parts: CallPart[]) => Promise<T>,
): Promise<T> {
  const work = () => oneMoment(db, async (tx) => read(tx, await partsAt(tx)));
  return (await partsAt(db)).length === 0 ? work() : movedReads(work);
}

/**
 * `read` of a period, with its shelves when some of its calls were moved, and
 * without when none was.
 */
export async function withMoved<T>(
  db: Database,
  reader: ModelCallReader,
  lines: PartLines,
  period: ModelCallPeriod,
  read: (db: Database, moved?: Moved) => Promise<T>,
  {
    named,
    anyLength = false,
    asked = period,
  }: {
    named?: string;
    anyLength?: boolean;
    /** What was asked for, of a period read wider than that. */
    asked?: ModelCallPeriod;
  } = {},
): Promise<T> {
  if (!mayBeMoved(period.since)) return read(db);
  return withParts(
    db,
    async (at) => {
      // Of every part: a refusal must not tell that `named`, which the reader
      // may not see, has calls.
      const all = await partsInPeriod(at, reader, period);
      if (all.length > 0 && !anyLength) refuseOverADay(asked);
      if (named === undefined) return all;
      const of = all.filter(({ namedIds }) => namedIds.includes(named));
      return of.length === 0 ||
        (await seenPlaces(at, reader, [named])).length > 0
        ? of
        : [];
    },
    async (tx, parts) =>
      parts.length === 0
        ? read(tx)
        : read(tx, await shelvesOf(tx, reader, lines, parts, named)),
  );
}
