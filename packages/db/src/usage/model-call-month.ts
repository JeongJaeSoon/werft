import type { ModelCallPeriod, ModelCallReader } from "@werft-ai/platform";
import { and, type SQL, sql } from "drizzle-orm";
import {
  CALL_DAY,
  CALL_DAY_WAIT,
  CALL_HOUR,
  CALL_LEFT_OUT,
  CALL_SUMMED_BY,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  modelCallAddedDays,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
} from "../schema.ts";
import {
  askedIn,
  type Calls,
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
  among?: SQL | undefined;
  inPlace?: SQL | undefined;
  onUnlike?: (() => void) | undefined;
};

const DAY_MS = 86_400_000;
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/**
 * A period's calls from its days added up: the whole of them, less those the
 * viewer may not see, and those in no day's figures one by one. Each row has
 * `added`, whether it is of the days'.
 */
export type AddedDays = {
  /** As model_call_day_sums has them, by CALL_SUMMED_BY. */
  sums: (period: ModelCallPeriod) => SQL;
  /** By CALL_SUMMED_BY and the wait `ms`: those that had a first response. */
  waits: (period: ModelCallPeriod) => SQL;
  /** As model_call_day_hours has them. */
  hours: SQL;
  /**
   * How many of `rows` (`by`, `n`: the added calls left) are not what the
   * places the viewer may see add up to on their own, by `by` of a place's
   * `day`. Both ways count the same calls, so anything but 0 is a hidden call
   * told or a seen one lost.
   */
  unlike: (rows: SQL, period: ModelCallPeriod, by: SQL) => SQL;
};

/**
 * `read` of a period's calls, in one moment: from its days added up when it
 * can be, and else from the calls themselves. What the days tell counts only
 * when `read` finds nothing `unlike` in it. `among` keeps some of the calls,
 * and `inPlace` those of one session or conversation, which its index finds.
 */
export function readPeriod<Row>(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  read: (
    tx: Database,
    of: { calls: Calls; days?: AddedDays },
  ) => Promise<{ rows: Row[]; unlike: number }>,
  { among, inPlace, onUnlike }: ReadOptions = {},
): Promise<Row[]> {
  return oneMoment(db, async (tx) => {
    const places =
      reader.agentIds === null && inPlace === undefined
        ? await placesIn(tx, reader, period, onUnlike)
        : null;
    if (places !== null) {
      const { from, where } = places.calls;
      const calls = { from, where: sql`${where} AND ${among ?? sql`true`}` };
      if (!period.daily || among !== undefined || places.few) {
        return (await read(tx, { calls })).rows;
      }
      const days = addedDaysOf(places, period);
      const told = await read(tx, { calls, days });
      if (told.unlike === 0) return told.rows;
      onUnlike?.();
    }
    const where = sql`${await inReach(tx, reader)} AND ${inPeriod(period)}
      AND ${and(among, inPlace) ?? sql`true`}`;
    const calls = {
      from: sql`${modelCalls} c`,
      where: await seenOnly(tx, reader, where),
    };
    return (await read(tx, { calls })).rows;
  });
}

/**
 * The calls of a period, of every agent, that the viewer may see, found
 * through the places its days name; null when they do not tell.
 */
export async function seenInDays(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
): Promise<Calls | null> {
  return (await placesIn(db, reader, period))?.calls ?? null;
}

/**
 * Where a period's calls were asked for, by its days added up and, of the
 * others, its calls. A day only partly in it names its places all the same.
 * Null when no day is added up, or its places are not all of its calls'.
 */
async function placesIn(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  onUnlike?: () => void,
) {
  const of = sql`c.workspace_id = ${reader.workspaceId}::uuid`;
  const within = ({ since, until }: ModelCallPeriod) =>
    sql`day >= ${dayOf(since)}::date AND day <= ${dayOf(new Date(until.getTime() - 1))}::date`;
  const marked = await planned<{ day: string }>(
    db,
    sql`SELECT day::text AS day FROM ${modelCallAddedDays} WHERE ${within(period)}`,
  );
  if (marked.length === 0) return null;
  const isMarked = new Set(marked.map(({ day }) => day));
  const days = sql`${sql.param([...isMarked])}::date[]`;
  // Where the days not added up begin: what is before is not looked through.
  let live = period.since;
  while (live < period.until && isMarked.has(dayOf(live))) {
    live = new Date((Math.floor(live.getTime() / DAY_MS) + 1) * DAY_MS);
  }
  /** Those in no day's figures, of `places` when they are known. */
  const besides = (within: ModelCallPeriod, places: SQL) => {
    const since = within.since > live ? within.since : live;
    return sql`(SELECT * FROM ${modelCalls} c
        WHERE ${of} AND ${inPeriod({ since, until: within.until })}
          AND ${CALL_DAY} <> ALL(${days}) AND ${places}
      UNION ALL SELECT * FROM ${modelCalls} c
        WHERE ${of} AND ${inPeriod(within)} AND ${CALL_LEFT_OUT}
          AND ${CALL_DAY} = ANY(${days}) AND ${places}) c`;
  };
  const inDays = (part: ModelCallPeriod) =>
    sql`workspace_id = ${reader.workspaceId}::uuid AND day = ANY(${days})
      AND ${within(part)}`;
  const places = await planned<Place & { calls: string | number }>(
    db,
    sql`SELECT session_id AS session, conversation_id AS conversation, sum(calls) AS calls
      FROM (SELECT session_id, conversation_id, calls FROM ${modelCallDayPlaces}
          WHERE ${inDays(period)}
        UNION ALL SELECT c.session_id, c.conversation_id, 0
          FROM ${besides(period, sql`true`)}) asked
      GROUP BY 1, 2`,
  );
  // A place not named would be a seen one's calls lost.
  const [added] = await planned<{ calls: string | number }>(
    db,
    sql`SELECT COALESCE(sum(calls), 0) AS calls FROM ${modelCallDayHours}
      WHERE ${inDays(period)}`,
  );
  const named = places.reduce((sum, { calls }) => sum + Number(calls), 0);
  if (Number(added?.calls) !== named) {
    onUnlike?.();
    return null;
  }
  const visible = await visibleOf(db, reader, places);
  const isVisible = new Set(visible);
  const seen: Place[] = [];
  const hidden: Place[] = [];
  let [seenCalls, hiddenCalls] = [0, 0];
  for (const { calls, ...place } of places) {
    if (isVisible.has(place.session ?? place.conversation ?? "")) {
      seen.push(place);
      seenCalls += Number(calls);
    } else {
      hidden.push(place);
      hiddenCalls += Number(calls);
    }
  }
  /** Found through each place's own index, which holds all that is read. */
  const callsOf = (of: readonly Place[]) => sql`(
    SELECT * FROM ${modelCalls} s
      WHERE s.session_id = ANY(${listed(of.map((place) => place.session))})
    UNION ALL SELECT * FROM ${modelCalls} t
      WHERE t.conversation_id = ANY(${listed(of.map((place) => place.conversation))})) c`;
  // With more hidden than seen, the calls of the places seen are fewer than
  // those to take away, or to look through.
  const few = hiddenCalls > seenCalls;
  const inSeen = askedIn(visible);
  const calls: Calls = few
    ? { from: callsOf(seen), where: sql`${of} AND ${inPeriod(period)}` }
    : {
        from: sql`${modelCalls} c`,
        where: sql`${of} AND ${inPeriod(period)} AND ${inSeen}`,
      };
  return { of, days, besides, inDays, callsOf, hidden, few, inSeen, calls };
}
type PlacesIn = NonNullable<Awaited<ReturnType<typeof placesIn>>>;

/** A period of whole days, told from those added up. */
function addedDaysOf(
  { of, days, besides, inDays, callsOf, hidden, inSeen }: PlacesIn,
  period: ModelCallPeriod,
): AddedDays {
  // The hidden calls are taken away one by one: adding them up first is a
  // second time over as many groups as there are in all.
  const tally = (
    within: ModelCallPeriod,
    added: SQL,
    ofCall: (sign: SQL) => SQL,
  ) => sql`
    SELECT ${added} WHERE ${inDays(within)}
    UNION ALL SELECT ${ofCall(sql`-1`)}, true
      FROM ${callsOf(hidden)} WHERE ${of} AND ${inPeriod(within)}
        AND ${CALL_DAY} = ANY(${days}) AND NOT ${CALL_LEFT_OUT}
    UNION ALL SELECT ${ofCall(sql`1`)}, false FROM ${besides(within, inSeen)}`;
  const summedBy = sql`day, agent_id, connection_id, model, kind, ended_as,
    http_status, slow`;
  return {
    sums: (within) =>
      tally(
        within,
        sql`${summedBy}, calls, input_tokens, output_tokens,
          cache_creation_input_tokens, cache_read_input_tokens, true AS added
          FROM ${modelCallDaySums}`,
        (sign) => sql`${CALL_SUMMED_BY}, ${sign}, ${sign} * c.input_tokens,
          ${sign} * c.output_tokens, ${sign} * c.cache_creation_input_tokens,
          ${sign} * c.cache_read_input_tokens`,
      ),
    waits: (within) =>
      tally(
        within,
        sql`${summedBy}, waited.ms, waited.calls, true AS added
          FROM ${modelCallDaySums}
          CROSS JOIN LATERAL unnest(waits_ms, waits_calls) waited(ms, calls)`,
        (sign) => sql`${CALL_SUMMED_BY}, ${CALL_DAY_WAIT}, ${sign}`,
      ),
    hours: tally(
      period,
      sql`hour, connection_id, model, ended_as, calls, true AS added
        FROM ${modelCallDayHours}`,
      (sign) =>
        sql`${CALL_HOUR}, c.connection_id, c.model, c.ended_as, ${sign}`,
    ),
    unlike: (rows, within, by) => sql`(SELECT count(*) FROM (
      SELECT 1 FROM (${rows}
        UNION ALL SELECT ${by}, -c.calls FROM (
          SELECT day, session_id, conversation_id, calls
          FROM ${modelCallDayPlaces} WHERE ${inDays(within)}) c WHERE ${inSeen}
      ) both_ways(by, n) GROUP BY by HAVING sum(n) <> 0) other)`,
  };
}
