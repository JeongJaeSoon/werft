import type { ModelCallPeriod, ModelCallReader } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  CALL_DAY,
  CALL_LEFT_OUT,
  callDayHours,
  callDaySums,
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

const DAY_MS = 86_400_000;
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/**
 * A period's calls from its days added up: the whole of them, less those the
 * viewer may not see, and those in no day's figures one by one. Each row has
 * `added`, whether it is of the days'.
 */
export type AddedDays = {
  /** In rows of model_call_day_sums. */
  sums: (period: ModelCallPeriod) => SQL;
  /** In rows of model_call_day_hours. */
  hours: SQL;
  /** The calls themselves that the viewer may see. */
  calls: Calls;
  /**
   * How many of `rows` (`by`, `n`: the added calls left) are not what the
   * places the viewer may see add up to on their own, by `by` of a place's
   * `day`. Both ways count the same calls, so anything but 0 is a hidden call
   * told or a seen one lost.
   */
  unlike: (rows: SQL, period: ModelCallPeriod, by: SQL) => SQL;
};

/**
 * `read` of a period's calls, of `among` alone if given, in one moment: from
 * its days added up when it can be, and else from the calls themselves. What
 * the days tell counts only when `read` finds nothing `unlike` in it.
 */
export function readPeriod<Row>(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  read: (
    tx: Database,
    of: { calls: Calls; days?: AddedDays },
  ) => Promise<{ rows: Row[]; unlike: number }>,
  { among, onUnlike }: { among?: SQL | undefined; onUnlike?: () => void } = {},
): Promise<Row[]> {
  return oneMoment(db, async (tx) => {
    const days =
      period.daily && reader.agentIds === null && among === undefined
        ? await addedDaysOf(tx, reader, period, onUnlike)
        : null;
    if (days !== null && "few" in days) {
      return (await read(tx, { calls: days.few })).rows;
    }
    if (days !== null) {
      const told = await read(tx, { calls: days.calls, days });
      if (told.unlike === 0) return told.rows;
      onUnlike?.();
    }
    const where = sql`${await inReach(tx, reader)} AND ${inPeriod(period)}
      AND ${among ?? sql`true`}`;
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

/**
 * How a daily period is read for one who reads every agent, or null for from
 * its calls: no day of it is added up. `few`: from those calls alone.
 */
async function addedDaysOf(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  onUnlike?: () => void,
): Promise<AddedDays | { few: Calls } | null> {
  const places = await placesIn(db, reader, period, onUnlike);
  if (places === null) return null;
  const { of, days, besides, inDays, callsOf, hidden, inSeen, calls } = places;
  if (places.few) return { few: calls };
  const tally = (
    table: SQL,
    rows: typeof callDaySums,
    within: ModelCallPeriod,
  ) => sql`
    SELECT added.*, true AS added FROM (SELECT * FROM ${table} WHERE ${inDays(within)}) added
    UNION ALL SELECT less.*, true FROM (${rows(
      sql`(SELECT * FROM ${callsOf(hidden)} WHERE ${of} AND ${inPeriod(within)}
        AND ${CALL_DAY} = ANY(${days}) AND NOT ${CALL_LEFT_OUT}) c`,
      -1,
    )}) less
    UNION ALL SELECT more.*, false FROM (${rows(besides(within, inSeen), 1)}) more`;
  return {
    sums: (within) => tally(sql`${modelCallDaySums}`, callDaySums, within),
    hours: tally(sql`${modelCallDayHours}`, callDayHours, period),
    calls,
    unlike: (rows, within, by) => sql`(SELECT count(*) FROM (
      SELECT 1 FROM (${rows}
        UNION ALL SELECT ${by}, -c.calls FROM (
          SELECT day, session_id, conversation_id, calls
          FROM ${modelCallDayPlaces} WHERE ${inDays(within)}) c WHERE ${inSeen}
      ) both_ways(by, n) GROUP BY by HAVING sum(n) <> 0) other)`,
  };
}
