import { TERMINAL_TURN_STATUS_VALUES } from "@werft-ai/contracts";
import {
  IN_FLIGHT_STATUSES,
  type SessionByRequesterRecord,
} from "@werft-ai/platform";
import {
  and,
  inArray,
  not,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { sessionPart } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// Whether a turn reported a cost is read from the one field finalize writes
// only when the worker had a figure, whatever status the turn ended in, so a
// reclassified ending (interrupted, context lost) keeps its
// meaning. `->>` is NULL for a missing key, a JSON null and a NULL row alike;
// a reported zero stays reported.
export const costReported = sql`(${turns.resultJson} ->> 'cost_usd') IS NOT NULL`;
// The one ending known never to have run: queued input cancelled on
// terminate or close. A legacy row without timestamps that ended any other
// way still counts as unreported.
export const neverRan = sql`(${turns.status} = 'cancelled' AND ${turns.startedAt} IS NULL AND ${turns.attemptId} IS NULL AND NOT ${turns.outcomeUnknown})`;

// The turns that keep a session usage's `cost.complete` false.
export const incomplete = or(
  and(
    inArray(turns.status, TERMINAL_TURN_STATUS_VALUES),
    not(costReported),
    not(neverRan),
  ),
  inArray(turns.status, IN_FLIGHT_STATUSES),
);
const ranUntil = sql`(CASE WHEN ${inArray(turns.status, IN_FLIGHT_STATUSES)} THEN now() ELSE ${turns.endedAt} END)`;
// Wall clock from start to end; an open turn runs until the read.
export const runSeconds = sql`greatest(extract(epoch FROM ${ranUntil} - ${turns.startedAt}), 0)`;
/** What of it fell between the two. */
export const runSecondsWithin = (since: SQL, until: SQL): SQL =>
  sql`greatest(extract(epoch FROM least(${ranUntil}, ${until}) - greatest(${turns.startedAt}, ${since})), 0)`;
export const ran = and(
  sql`${turns.startedAt} IS NOT NULL`,
  or(
    inArray(turns.status, IN_FLIGHT_STATUSES),
    and(
      inArray(turns.status, TERMINAL_TURN_STATUS_VALUES),
      sql`${turns.endedAt} IS NOT NULL`,
    ),
  ),
);

// A session a person started, by hand or with an API key; neither is the
// agent's own (a routine, a Slack bot), as conversation calls split by root.
export const personStarted = sql`(${sessions.createdByUserId} IS NOT NULL OR ${sessions.createdByApiKeyId} IS NOT NULL)`;

/** `cost` summed where `person` holds and where not: the two add up to its sum. */
export function requesterSplit(cost: SQLWrapper, person: SQLWrapper) {
  const where = (on: SQL) =>
    sql<string>`coalesce(sum(${cost}) FILTER (WHERE ${on}), 0)::text`;
  return {
    personUsd: where(sql`${person}`),
    agentUsd: where(sql`NOT ${person}`),
  };
}

export type RequesterTotals = {
  total_person_usd: string;
  total_agent_usd: string;
};

export const requesterOf = (
  row: RequesterTotals,
): SessionByRequesterRecord => ({
  personUsd: row.total_person_usd,
  agentUsd: row.total_agent_usd,
});

/** The split of the `sessions` a read counts, in the caller's snapshot. */
export async function readRequesterTotals(
  tx: Database,
  from: SQL,
): Promise<SessionByRequesterRecord> {
  const split = requesterSplit(sessionPart.costUsd, personStarted);
  const [row] = rowsOf<RequesterTotals>(
    await tx.execute(sql`
      SELECT ${split.personUsd} AS total_person_usd, ${split.agentUsd} AS total_agent_usd
      FROM ${from}`),
  );
  if (!row) throw new Error("session requester split read returned no row");
  return requesterOf(row);
}
