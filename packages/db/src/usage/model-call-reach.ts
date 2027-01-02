import type { ModelCallPeriod, ModelCallReader } from "@werft-ai/platform";
import { eq, inArray, or, type SQL, sql } from "drizzle-orm";
import {
  conversationVisibleTo,
  sessionVisibleTo,
  withinSpans,
} from "../access-control/index.ts";
import { hiddenExchanges } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  currentRequestSignal,
  RequestDeadlineExceededError,
} from "../request-deadline.ts";
import { modelCalls, sessions } from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** What a read is of: calls named `c`, and which of them. */
export type Calls = { from: SQL; where: SQL };

const at = (date: Date) => sql`${date.toISOString()}::timestamptz`;

/**
 * The calls of the threads an owner hid. A conversation is hidden a thread at
 * a time, so who may see it does not tell them apart from its others.
 */
export const hiddenCalls = async (
  db: Database,
  { workspaceId }: ModelCallReader,
): Promise<string[]> =>
  rowsOf<{ exchange_id: string }>(
    await db.execute(hiddenExchanges(workspaceId)),
  ).map((row) => row.exchange_id);

/**
 * The calls the enclosing query reads as `c`, before who may see each: none
 * of a hidden thread.
 */
export async function inReach(
  db: Database,
  reader: ModelCallReader,
): Promise<SQL> {
  const { workspaceId, viewer, agentIds, spans, own } = reader;
  const hidden = await hiddenCalls(db, reader);
  const every = sql`c.workspace_id = ${workspaceId}::uuid
    AND c.exchange_id <> ALL(${sql.param(hidden)}::text[])`;
  if (agentIds === null) return every;
  const reached = [inArray(sql`c.agent_id`, [...agentIds])];
  // A call is of when it was made, whichever team its session is of: so is
  // what it cost.
  if (spans !== undefined) {
    reached.push(withinSpans(sql`c.agent_id`, sql`c.ended_at`, spans));
  }
  if (own && viewer.userId !== null) {
    // Listed first: only then are they found by an index and not among a
    // period's calls.
    const started = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.createdByUserId, viewer.userId));
    reached.push(
      sql`c.requester_user_id = ${viewer.userId}::uuid`,
      sql`c.session_id = ANY(${listed(started.map(({ id }) => id))})`,
    );
  }
  return sql`${every} AND ${or(...reached)}`;
}

export const inPeriod = ({ since, until }: ModelCallPeriod): SQL =>
  sql`c.ended_at >= ${at(since)} AND c.ended_at < ${at(until)}`;

export const listed = (ids: readonly (string | null)[]): SQL =>
  sql`${sql.param(ids.filter((id) => id !== null))}::uuid[]`;

/** Every statement of `work` reads the same moment. */
export const oneMoment = <T>(
  db: Database,
  work: (tx: Database) => Promise<T>,
): Promise<T> =>
  db.transaction(work, {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });

/**
 * The planner takes a month's calls for far more groups than they make. So it
 * would compile the plan, which takes longer than the read, spill the groups
 * to disk, and leave its workers idle. `shared`: unless a page is found with
 * no look at the period, where starting the workers takes longer. `hashed`:
 * its groups are found by hash, as they fit in memory and their rows do not.
 * A read is many of these: it ends at the next one once its client hung up.
 */
export const planned = async <T>(
  db: Database,
  statement: SQL,
  shared = true,
  hashed = false,
) => {
  if (currentRequestSignal()?.aborted) throw new RequestDeadlineExceededError();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    await tx.execute(sql`SET LOCAL work_mem = '32MB'`);
    if (hashed) await tx.execute(sql`SET LOCAL enable_sort = off`);
    if (shared) {
      await tx.execute(sql`SET LOCAL parallel_setup_cost = 0`);
      await tx.execute(sql`SET LOCAL parallel_tuple_cost = 0`);
    }
    return rowsOf<T>(await tx.execute(statement));
  });
};

/** Where a call was asked for: one of the two. */
export type Place = { session: string | null; conversation: string | null };

/** The ids of the places the viewer may see. */
export async function visibleOf(
  db: Database,
  { viewer }: ModelCallReader,
  places: readonly Place[],
  shared = true,
): Promise<string[]> {
  const visible = await planned<{ place: string }>(
    db,
    sql`SELECT ${sessions.id} AS place FROM ${sessions}
      WHERE ${sessions.id} = ANY(${listed(places.map((of) => of.session))})
        AND ${sessionVisibleTo(db, viewer, "view_session", true)} AND NOT ${sessionCleanedUp(sessions.id)}
      UNION ALL
      SELECT place FROM unnest(${listed(places.map((of) => of.conversation))}) place
      WHERE ${conversationVisibleTo(viewer, sql`place`)}`,
    shared,
  );
  return visible.map(({ place }) => place);
}

export const askedIn = (places: readonly string[]): SQL =>
  sql`COALESCE(c.session_id, c.conversation_id) = ANY(${listed(places)})`;

/**
 * `where`, kept to the calls whose session or conversation the viewer may
 * see; one that names neither is hidden. Every figure and list is of these
 * alone, so no number tells that a hidden call is there. Asked once a place,
 * and in statements of their own: joined to the calls, the rule is asked of
 * far more than those read.
 */
export async function seenOnly(
  db: Database,
  reader: ModelCallReader,
  where: SQL,
  { from = sql`${modelCalls} c`, shared = true } = {},
): Promise<SQL> {
  const places = await planned<Place>(
    db,
    sql`SELECT c.session_id AS session, c.conversation_id AS conversation
      FROM ${from} WHERE ${where} GROUP BY 1, 2`,
    shared,
  );
  return sql`${where} AND ${askedIn(await visibleOf(db, reader, places, shared))}`;
}
