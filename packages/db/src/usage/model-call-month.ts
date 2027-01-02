import type {
  ModelCallFilter,
  ModelCallPeriod,
  ModelCallReader,
} from "@werft-ai/platform";
import { and, inArray, or, type SQL, sql } from "drizzle-orm";
import { servedTitle } from "../conversations/index.ts";
import {
  CALL_DAY,
  CALL_DAY_WAIT,
  CALL_HOUR,
  CALL_LEFT_OUT,
  CALL_SUMMED_BY,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  modelCallAddedDays,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  sessions,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  askedIn,
  type Calls,
  hiddenCalls,
  inPeriod,
  inReach,
  listed,
  oneMoment,
  type Place,
  planned,
  seenOnly,
  visibleOf,
} from "./model-call-reach.ts";

type ReadOptions = {
  wanted?: Wanted | undefined;
  inPlace?: SQL | undefined;
  onUnlike?: (() => void) | undefined;
};

/** The calls `c` of `period` `where`, by `by` and the wait `ms` each had. */
type DayWaits = { period: ModelCallPeriod; by: SQL; where: SQL };

const DAY_MS = 86_400_000;
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/**
 * A period's calls from its days added up: the open part of them, less what
 * of it the viewer may not see, with what they may see of the other, and
 * those in no day's figures one by one. Each row has `added`: true of the open
 * part and what is taken from it, which is never less than nothing; null of
 * what it lacks; false of those in no day's figures and of what a text looked
 * for adds or takes away.
 */
export type AddedDays = {
  /**
   * The calls read one by one, which the others go on from as `apart`, added
   * up for either of them and for `waits`: read once, as a month's hidden
   * calls take longer to read than all of its days, and never kept, as there
   * are more than the memory of a query holds.
   */
  apart: (read: "sums" | "hours", waits?: DayWaits) => SQL;
  /** Which rows `c` have the text looked for, when one is. */
  kept: SQL | undefined;
  /** As model_call_day_sums has them, by CALL_SUMMED_BY. */
  sums: SQL;
  /** The same as `apart` was given. */
  waits: (waits: DayWaits) => SQL;
  /** As model_call_day_hours has them. */
  hours: SQL;
  /**
   * How many of `rows` (`day`, `n`: the calls of the days, `added` or null)
   * are not what the places the viewer may see add up to on their own, by
   * day. Both ways count the same calls, so anything but 0 is a hidden call
   * told or a seen one lost.
   */
  unlike: (rows: SQL) => SQL;
};

export const hasText = (name: SQL, text: string): SQL =>
  sql`strpos(lower(${name}), lower(${text})) > 0`;

/** The agents with `text` in their name, of those named to the reader. */
const agentsNamed = ({ hiddenAgentIds }: ModelCallReader, text: string) =>
  sql`SELECT id FROM ${agents} WHERE ${hasText(sql`name`, text)}
    AND id <> ALL(${listed(hiddenAgentIds)})`;

/**
 * `text` in the title a session `s` is served with. The one it has is looked
 * through first: that is cheap, and it has all the served one does.
 */
const titled = (db: Database, { viewer }: ModelCallReader, text: string) =>
  sql`${hasText(sql`s.title`, text)} AND ${hasText(servedTitle("s", { db, viewer }), text)}`;

/** A text looked for, and the conversations whose channel's name has it. */
export type Wanted = { text: string; channelsNamed: readonly string[] };

export const wantedOf = ({
  text,
  channelsNamed = [],
}: ModelCallFilter): Wanted | undefined =>
  text === undefined ? undefined : { text, channelsNamed };

/** The text in one of a call's names as the reader is told them, in any case. */
export function named(
  db: Database,
  reader: ModelCallReader,
  { text, channelsNamed }: Wanted,
): SQL {
  return sql`(${hasText(sql`c.model`, text)} OR ${hasText(sql`c.connection_id`, text)}
    OR c.agent_id IN (${agentsNamed(reader, text)})
    OR c.session_id IN (SELECT s.id FROM ${sessions} s WHERE ${titled(db, reader, text)})
    OR c.conversation_id = ANY(${listed(channelsNamed)}))`;
}

/**
 * `read` of a period's calls, in one moment: from its days added up when it
 * can be, and else from the calls themselves. What the days tell counts only
 * when `read` finds nothing `unlike` in it. `wanted` keeps the calls with it
 * in a name, and `inPlace` those of one session or conversation, which its
 * index finds.
 */
export function readPeriod<Row>(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  read: (
    tx: Database,
    of: { calls: Calls; days?: AddedDays },
  ) => Promise<{ rows: Row[]; unlike: number }>,
  { wanted, inPlace, onUnlike }: ReadOptions = {},
): Promise<Row[]> {
  return oneMoment(db, async (tx) => {
    const places =
      reader.agentIds === null && inPlace === undefined
        ? await placesIn(tx, reader, period, onUnlike)
        : null;
    if (places !== null) {
      const names =
        wanted && (await namesIn(tx, reader, places, period, wanted));
      const { calls } = names ?? places;
      if (!period.daily || places.few) {
        return (await read(tx, { calls })).rows;
      }
      const days = addedDaysOf(places, period, names);
      const told = await read(tx, { calls, days });
      if (told.unlike === 0) return told.rows;
      onUnlike?.();
    }
    const where = sql`${await inReach(tx, reader)} AND ${inPeriod(period)}
      AND ${and(wanted && named(tx, reader, wanted), inPlace) ?? sql`true`}`;
    const calls = {
      from: sql`${modelCalls} c`,
      where: await seenOnly(tx, reader, where),
    };
    return (await read(tx, { calls })).rows;
  });
}

/**
 * The calls of a period, of every agent, that the viewer may see and that
 * have what is `wanted` in a name, found through the places its days name;
 * null when they do not tell. `newest`: whether the newest calls of all are
 * likely to have enough of them, and `where` tells these from any other.
 */
export async function seenInDays(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  wanted: Wanted | undefined,
): Promise<(Calls & { newest: boolean }) | null> {
  const places = await placesIn(db, reader, period);
  if (places === null) return null;
  if (wanted === undefined) return { ...places.calls, newest: false };
  const names = await namesIn(db, reader, places, period, wanted);
  return { ...names.calls, newest: names.most };
}

/**
 * Where a period's calls were asked for, by its days added up and, of the
 * others, its calls. A day only partly in it names its places all the same.
 * Null when no day is added up, or its places are not all of its calls'; and
 * when a call of it is of a hidden thread, which its conversation's sums hold
 * with the others.
 */
async function placesIn(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  onUnlike?: () => void,
) {
  const of = sql`c.workspace_id = ${reader.workspaceId}::uuid`;
  const onDays = ({ since, until }: ModelCallPeriod) =>
    sql`day >= ${dayOf(since)}::date AND day <= ${dayOf(new Date(until.getTime() - 1))}::date`;
  const marked = await planned<{ day: string }>(
    db,
    sql`SELECT day::text AS day FROM ${modelCallAddedDays} WHERE ${onDays(period)}`,
  );
  if (marked.length === 0) return null;
  const hidden = await db.execute(sql`SELECT 1 FROM ${modelCalls} c
    WHERE c.exchange_id = ANY(${sql.param(await hiddenCalls(db, reader))}::text[])
      AND ${inPeriod(period)} LIMIT 1`);
  if (rowsOf(hidden).length > 0) return null;
  const isMarked = new Set(marked.map(({ day }) => day));
  const days = sql`${sql.param([...isMarked])}::date[]`;
  // Where the days not added up begin: what is before is not looked through.
  let live = period.since;
  while (live < period.until && isMarked.has(dayOf(live))) {
    live = new Date((Math.floor(live.getTime() / DAY_MS) + 1) * DAY_MS);
  }
  /** Those in no day's figures, of `places` when they are known. */
  const besides = (places: SQL) => sql`(SELECT * FROM ${modelCalls} c
      WHERE ${of} AND ${inPeriod({ since: live, until: period.until })}
        AND ${CALL_DAY} <> ALL(${days}) AND ${places}
    UNION ALL SELECT * FROM ${modelCalls} c
      WHERE ${of} AND ${inPeriod(period)} AND ${CALL_LEFT_OUT}
        AND ${CALL_DAY} = ANY(${days}) AND ${places}) c`;
  const inDays = (part: ModelCallPeriod, open = [true, false]) =>
    sql`workspace_id = ${reader.workspaceId}::uuid AND day = ANY(${days})
      AND ${onDays(part)} AND open = ANY(${sql.param(open)}::boolean[])`;
  const counted = sql`COALESCE(sum(calls), 0) AS calls,
    COALESCE(sum(calls) FILTER (WHERE open), 0) AS open`;
  type Counted = { calls: string | number; open: string | number };
  const places = await planned<Place & Counted>(
    db,
    sql`SELECT session_id AS session, conversation_id AS conversation, ${counted}
      FROM (SELECT session_id, conversation_id, calls, open FROM ${modelCallDayPlaces}
          WHERE ${inDays(period)}
        UNION ALL SELECT c.session_id, c.conversation_id, 0, false
          FROM ${besides(sql`true`)}) asked
      GROUP BY 1, 2`,
  );
  // A place not named would be a seen one's calls lost, and so would those
  // of one split otherwise than its calls were.
  const [added] = await planned<Counted>(
    db,
    sql`SELECT ${counted} FROM ${modelCallDayHours} WHERE ${inDays(period)}`,
  );
  const sumOf = (of: "calls" | "open") =>
    places.reduce((sum, place) => sum + Number(place[of]), 0);
  const all = sumOf("calls");
  if (Number(added?.calls) !== all || Number(added?.open) !== sumOf("open")) {
    onUnlike?.();
    return null;
  }
  const visible = await visibleOf(db, reader, places);
  const isVisible = new Set(visible);
  const seen: (Place & { calls: number; open: number })[] = [];
  // Added up as open and hidden from the viewer, and the other way around.
  const taken: Place[] = [];
  const missed: Place[] = [];
  /** Of the two, those open on some of the days alone. */
  const mixed: string[] = [];
  let [seenCalls, wrongCalls] = [0, 0];
  for (const { session, conversation, ...counts } of places) {
    const place = { session, conversation };
    const id = session ?? conversation ?? "";
    const [calls, open] = [Number(counts.calls), Number(counts.open)];
    const sees = isVisible.has(id);
    if (sees) {
      seen.push({ ...place, calls, open });
      seenCalls += calls;
    }
    const wrong = sees ? calls - open : open;
    if (wrong === 0) continue;
    (sees ? missed : taken).push(place);
    wrongCalls += wrong;
    if (wrong < calls) mixed.push(id);
  }
  /** Found through each place's own index, which holds all that is read. */
  const callsOf = (of: readonly Place[]) => sql`(
    SELECT * FROM ${modelCalls} s
      WHERE s.session_id = ANY(${listed(of.map((place) => place.session))})
    UNION ALL SELECT * FROM ${modelCalls} t
      WHERE t.conversation_id = ANY(${listed(of.map((place) => place.conversation))})) c`;
  /** The calls of `some` places, of the days each was added up as `open`. */
  const addedAs = (open: boolean, some: readonly Place[]) =>
    sql`${callsOf(some)} WHERE ${of} AND ${inPeriod(period)}
      AND ${CALL_DAY} = ANY(${days}) AND NOT ${CALL_LEFT_OUT} AND ${
        mixed.length === 0
          ? sql`true`
          : sql`(NOT ${askedIn(mixed)}
            OR (COALESCE(c.session_id, c.conversation_id), ${CALL_DAY}) IN (
              SELECT COALESCE(session_id, conversation_id), day
              FROM ${modelCallDayPlaces} WHERE ${inDays(period, [open])}))`
      }`;
  const inSeen = askedIn(visible);
  /**
   * What puts the days' open part right for the viewer, but for the places
   * `aside`: seen, open on no day, and read for nothing, as they have no name
   * that is looked for.
   */
  const putRight = (aside: ReadonlySet<string> = new Set()) => ({
    missed: addedAs(
      false,
      missed.filter((of) => !aside.has(of.session ?? of.conversation ?? "")),
    ),
    taken: addedAs(true, taken),
    inSeen:
      aside.size === 0
        ? inSeen
        : askedIn(visible.filter((id) => !aside.has(id))),
  });
  // With more hidden than seen, the calls of the places seen are fewer than
  // those to look through.
  const calls: Calls = {
    from: all - seenCalls > seenCalls ? callsOf(seen) : sql`${modelCalls} c`,
    where: sql`${of} AND ${inPeriod(period)} AND ${inSeen}`,
  };
  return {
    of,
    days,
    besides,
    onDays,
    inDays,
    callsOf,
    seen,
    seenCalls,
    putRight,
    /** Whether that is more to read than all the viewer sees. */
    few: wrongCalls > seenCalls,
    calls,
  };
}
type PlacesIn = NonNullable<Awaited<ReturnType<typeof placesIn>>>;

/**
 * What has the text in one of its names: the calls `summed`, by what the days
 * are added up by, and the `places` the viewer may see. Asked of each name
 * once, and not of each call. `calls` are both. When most of what the viewer
 * sees is of those places, `most` is true and `places` are the others: fewer
 * to read, they are what is taken away. `aside` are those of no day's open
 * part and with no name that has the text: in no figure, as a hidden one is.
 */
async function namesIn(
  db: Database,
  reader: ModelCallReader,
  { of, inDays, besides, callsOf, seen, seenCalls, calls }: PlacesIn,
  period: ModelCallPeriod,
  { text, channelsNamed }: Wanted,
) {
  const has = (name: SQL) => hasText(name, text);
  const found = await planned<{ part: string; name: string }>(
    db,
    sql`WITH used AS MATERIALIZED (
        SELECT DISTINCT model, connection_id FROM (
          SELECT model, connection_id FROM ${modelCallDayHours} WHERE ${inDays(period)}
          UNION ALL SELECT c.model, c.connection_id
            FROM ${besides(sql`true`)}) every)
      SELECT DISTINCT 'model' AS part, model AS name FROM used WHERE ${has(sql`model`)}
      UNION ALL SELECT DISTINCT 'connection', connection_id FROM used
        WHERE ${has(sql`connection_id`)}
      UNION ALL SELECT 'agent', id::text FROM (${agentsNamed(reader, text)}) a
      UNION ALL SELECT 'place', s.id::text FROM ${sessions} s
        WHERE s.id = ANY(${listed(seen.map((place) => place.session))})
          AND ${titled(db, reader, text)}`,
  );
  const namesOf = (part: string) =>
    found.filter((row) => row.part === part).map(({ name }) => name);
  const isNamed = new Set([...namesOf("place"), ...channelsNamed]);
  const [named, others]: [Place[], Place[]] = [[], []];
  let namedCalls = 0;
  const unopened = new Set<string>();
  for (const { calls, open, ...place } of seen) {
    const id = place.session ?? place.conversation ?? "";
    const has = isNamed.has(id);
    (has ? named : others).push(place);
    if (has) namedCalls += calls;
    else if (open === 0) unopened.add(id);
  }
  const most = namedCalls * 2 > seenCalls;
  const [models, connections, agentIds] = [
    namesOf("model"),
    namesOf("connection"),
    namesOf("agent"),
  ];
  const placesAlone =
    models.length + connections.length + agentIds.length === 0;
  // A call of any place may have the text in its model's name.
  const aside = placesAlone ? unopened : new Set<string>();
  const summed = sql`COALESCE(${or(
    inArray(sql`c.model`, models),
    inArray(sql`c.connection_id`, connections),
    inArray(sql`c.agent_id`, agentIds),
  )}, false)`;
  const inNamed = most
    ? sql`NOT ${askedIn(others.flatMap((of) => of.session ?? of.conversation ?? []))}`
    : askedIn([...isNamed]);
  const both: Calls =
    !most && placesAlone
      ? { from: callsOf(named), where: sql`${of} AND ${inPeriod(period)}` }
      : {
          from: calls.from,
          where: sql`${calls.where} AND (${summed} OR ${inNamed})`,
        };
  const places = most
    ? others.filter((of) => !aside.has(of.session ?? of.conversation ?? ""))
    : named;
  return { summed, most, places, aside, calls: both };
}
type NamesIn = Awaited<ReturnType<typeof namesIn>>;

/** A period of whole days, told from those added up. */
function addedDaysOf(
  { of, besides, onDays, inDays, callsOf, putRight }: PlacesIn,
  period: ModelCallPeriod,
  names?: NamesIn,
): AddedDays {
  const { missed, taken, inSeen } = putRight(names?.aside);
  const open = inDays(period, [true]);
  // Whether a call has the text in the name of its place: of most, until the
  // others' are taken away.
  const most = names?.most ?? false;
  const each = (sign: SQL, added: boolean | null, named: boolean) => sql`
    SELECT ${CALL_HOUR} AS hour, ${CALL_SUMMED_BY}, ${CALL_DAY_WAIT} AS ms,
      ${sign} AS calls, ${sign} * c.input_tokens AS input_tokens,
      ${sign} * c.output_tokens AS output_tokens,
      ${sign} * c.cache_creation_input_tokens AS cache_creation_input_tokens,
      ${sign} * c.cache_read_input_tokens AS cache_read_input_tokens,
      ${added}::boolean AS added, ${named}::boolean AS named`;
  const readOneByOne = sql`${each(sql`-1`, true, most)} FROM ${taken}
    UNION ALL ${each(sql`1`, null, most)} FROM ${missed}
    UNION ALL ${each(sql`1`, false, most)} FROM ${besides(inSeen)}
    ${
      names &&
      sql`UNION ALL ${each(most ? sql`-1` : sql`1`, false, true)} FROM ${callsOf(names.places)}
        WHERE ${of} AND ${inPeriod(period)} AND NOT ${names.summed}`
    }`;
  const tokens = [
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
  ].map((kind) => sql.identifier(kind));
  const read = {
    sums: {
      by: sql`day, agent_id, connection_id, model, kind, ended_as, http_status, slow`,
      also: sql.join(
        tokens.map((kind) => sql`, sum(${kind}) AS ${kind}`),
        sql``,
      ),
    },
    hours: { by: sql`hour, connection_id, model, ended_as`, also: sql`` },
  };
  const sums = sql`${read.sums.by}, calls, ${sql.join(tokens, sql`, `)}`;
  return {
    apart: (which, waits) => sql`
      SELECT ${read[which].by}, added, named, by, ms, GROUPING(ms) = 0 AS waited,
        sum(calls)::integer AS calls, sum(calls) FILTER (WHERE told) AS told
        ${read[which].also}
      FROM (SELECT c.*, ${waits?.by ?? sql`NULL::text`} AS by,
          ${waits ? sql`${waits.where} AND ${onDays(waits.period)}` : sql`false`}
            AND c.ms IS NOT NULL AS told
        FROM (${readOneByOne}) c) c
      GROUP BY GROUPING SETS ((${read[which].by}, added, named), (by, ms, added))`,
    kept: names && sql`(${names.summed} OR c.named)`,
    sums: sql`SELECT ${sums}, true AS added, ${most}::boolean AS named
        FROM ${modelCallDaySums} WHERE ${open}
      UNION ALL SELECT ${sums}, added, named FROM apart WHERE NOT waited`,
    waits: ({ period, by, where }) => sql`
      SELECT by, ms, sum(calls) AS calls,
        COALESCE(sum(calls) FILTER (WHERE added), 0) AS added
      FROM (SELECT ${by} AS by, waited.ms, sum(waited.calls) AS calls, true AS added
          FROM (SELECT *, ${most}::boolean AS named FROM ${modelCallDaySums}
            WHERE ${inDays(period, [true])}) c
          CROSS JOIN LATERAL unnest(c.waits_ms, c.waits_calls) waited(ms, calls)
          WHERE ${where} GROUP BY 1, 2
        UNION ALL SELECT by, ms, told, added FROM apart
          WHERE waited AND told IS NOT NULL) c
      GROUP BY 1, 2
      HAVING sum(calls) <> 0 OR sum(calls) FILTER (WHERE added) < 0`,
    hours: sql`SELECT hour, connection_id, model, ended_as, calls, true AS added
        FROM ${modelCallDayHours} WHERE ${open}
      UNION ALL SELECT hour, connection_id, model, ended_as, calls, added
        FROM apart WHERE NOT waited`,
    unlike: (rows) => sql`(SELECT count(*) FROM (
      SELECT 1 FROM (${rows}
        UNION ALL SELECT c.day, -c.calls FROM (
          SELECT day, session_id, conversation_id, calls
          FROM ${modelCallDayPlaces} WHERE ${inDays(period)}) c WHERE ${inSeen}
      ) both_ways(day, n) GROUP BY day HAVING sum(n) <> 0) other)`,
  };
}
