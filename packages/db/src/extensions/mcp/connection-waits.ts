import { MCP_ACCOUNT_ASK_OPEN_FOR_MS } from "@werft-ai/platform";
import {
  and,
  eq,
  inArray,
  isNotNull,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { mcpConnectionWaits as waits } from "../../schema.ts";
import { rowsOf } from "../../statement-rows.ts";

// A person's stop of it stands.
const HEARD_OUTSIDE = {
  needsPerson: sql`coalesce(${waits.needsPerson}, 'outside')`,
};

/**
 * Keeps that the work asked for in a turn stopped for want of an account of
 * the server, for a day from now: once for that work and server, however often
 * a call was refused and in whichever of its turns. Its id is the same each
 * time, but for work that stops there again after its wait was over.
 */
export async function insertConnectionWait(
  tx: Database,
  wait: {
    serverId: string;
    sessionId: string;
    /** The turn that began the work, which later ones may carry on. */
    asked: number;
    requesterUserId: string;
    /** Whose connection had ended; null when there was none to use. */
    account: "own" | "agent" | "workspace" | null;
    /** Whether someone from outside is heard in it, as it is judged now. */
    outside: boolean;
  },
): Promise<string> {
  await tx.delete(waits).where(
    and(
      eq(waits.sessionId, wait.sessionId),
      eq(waits.turnSequence, wait.asked),
      eq(waits.serverId, wait.serverId),
      or(
        ne(waits.state, "waiting"),
        lte(waits.expiresAt, DB_NOW),
        // Stopped, and at it again since.
        wait.outside ? undefined : isNotNull(waits.needsPerson),
      ),
    ),
  );
  const rows = await tx
    .insert(waits)
    .values({
      id: crypto.randomUUID(),
      serverId: wait.serverId,
      sessionId: wait.sessionId,
      turnSequence: wait.asked,
      requesterUserId: wait.requesterUserId,
      account: wait.account,
      needsPerson: wait.outside ? "outside" : null,
      judgedAt: DB_NOW,
      since: DB_NOW,
      expiresAt: sql`${DB_NOW} + make_interval(secs => ${MCP_ACCOUNT_ASK_OPEN_FOR_MS / 1000})`,
    })
    .onConflictDoUpdate({
      target: [waits.sessionId, waits.turnSequence, waits.serverId],
      set: { judgedAt: DB_NOW, ...(wait.outside && HEARD_OUTSIDE) },
    })
    .returning({ id: waits.id });
  return (rows[0] as { id: string }).id;
}

/**
 * Ends the waits no account came for in their day, and one taken up that could
 * still not go on an hour past it.
 */
export async function endOldConnectionWaits(db: Database): Promise<void> {
  await db
    .update(waits)
    .set({ state: "ended" })
    .where(
      or(
        and(eq(waits.state, "waiting"), lte(waits.expiresAt, DB_NOW)),
        and(
          eq(waits.state, "going_on"),
          lte(waits.expiresAt, sql`${DB_NOW} - interval '1 hour'`),
        ),
      ),
    );
}

/** The waits whose sessions had turns begin or end since they were judged. */
export async function connectionWaitsToJudge(
  db: Database,
  limit: number,
): Promise<{ id: string; sessionId: string; asked: number; at: string }[]> {
  return rowsOf(
    await db.execute(sql`
      SELECT w.id, w.session_id AS "sessionId", w.turn_sequence AS asked,
        now()::text AS at
      FROM mcp_connection_waits w
      WHERE w.state = 'waiting' AND w.needs_person IS NULL AND EXISTS (
        SELECT 1 FROM turns jt WHERE jt.session_id = w.session_id
          AND greatest(jt.delivery_started_at, jt.ended_at) > w.judged_at)
      ORDER BY w.judged_at, w.id LIMIT ${limit}`),
  );
}

/** Keeps how a wait was judged `at` that time. */
export async function judgedConnectionWait(
  db: Database,
  judged: { id: string; at: string; outside: boolean },
): Promise<void> {
  await db
    .update(waits)
    .set({
      judgedAt: sql`${judged.at}::timestamptz`,
      ...(judged.outside && HEARD_OUTSIDE),
    })
    .where(eq(waits.id, judged.id));
}

/**
 * Takes a wait up. The work's others end with it: it goes on whole, and waits
 * anew for a server it still lacks.
 */
export async function takeUpConnectionWait(
  tx: Database,
  wait: { id: string; sessionId: string; asked: number },
): Promise<void> {
  await tx
    .update(waits)
    .set({
      state: sql`CASE WHEN ${waits.id} = ${wait.id}::uuid THEN 'going_on' ELSE 'ended' END`,
    })
    .where(
      and(
        eq(waits.sessionId, wait.sessionId),
        eq(waits.turnSequence, wait.asked),
        eq(waits.state, "waiting"),
      ),
    );
}

/** Its work went on, or is not to any more; what was said first of it holds. */
export async function endConnectionWait(
  tx: Database,
  id: string,
  as: "went_on" | "ended" = "ended",
): Promise<void> {
  await tx
    .update(waits)
    .set({ state: as })
    .where(
      and(eq(waits.id, id), inArray(waits.state, ["waiting", "going_on"])),
    );
}

/**
 * Keeps that a person stopped the work of the session's waits, or of those
 * `askedBy` asked for, or of the turn `asked`, taken up too. `goingOf` is the query of the ids of those
 * that would have gone on, given which waits `w` the stop is of: read in the
 * same statement, before the stop is kept. How many they were.
 */
export async function stopConnectionWaits(
  tx: Database,
  {
    sessionId,
    askedBy,
    asked,
  }: { sessionId: string; askedBy: string | null; asked?: number },
  goingOf: (ofStop: SQL) => SQL,
): Promise<number> {
  const ofStop = (w: SQL) => sql`(${w}.session_id = ${sessionId}::uuid
    AND ${w}.state IN ('waiting', 'going_on')
    ${askedBy === null ? sql`` : sql`AND ${w}.requester_user_id = ${askedBy}::uuid`}
    ${asked === undefined ? sql`` : sql`AND ${w}.turn_sequence = ${asked}`})`;
  const rows = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      WITH going AS (${goingOf(ofStop(sql`w`))})
      UPDATE mcp_connection_waits kept SET needs_person = 'stopped'
      WHERE ${ofStop(sql`kept`)}
      RETURNING kept.id IN (SELECT going.id FROM going) AS stopped`),
  );
  return rows.filter(({ stopped }) => stopped).length;
}

/** Ends those of work a person asked for in the workspace, taken up too. */
export async function endConnectionWaitsOfPerson(
  tx: Database,
  person: { workspaceId: string; userId: string },
): Promise<void> {
  await tx
    .update(waits)
    .set({ state: "ended" })
    .where(
      and(
        eq(waits.requesterUserId, person.userId),
        inArray(waits.state, ["waiting", "going_on"]),
        sql`${waits.serverId} IN (SELECT sv.id FROM workspace_mcp_servers sv
          WHERE sv.workspace_id = ${person.workspaceId}::uuid)`,
      ),
    );
}

/**
 * How the work of wait `id` stands, as its `state`: one that ended as the
 * work's other was taken up went on with that one. Null for no such wait.
 * Whether one that waits would go on, `connectionWaitGoesOn` says.
 */
export const connectionWaitNow = (id: SQL) => sql`(
  SELECT CASE
    WHEN bool_or(cw.state = 'waiting' AND cw.expires_at > now()) THEN 'waiting'
    WHEN bool_or(wt.state = 'went_on') THEN 'went_on'
    WHEN bool_or(wt.state = 'going_on') THEN 'going_on'
    WHEN count(*) > 0 THEN 'ended' END
  FROM mcp_connection_waits cw
  JOIN mcp_connection_waits wt ON wt.session_id = cw.session_id
    AND wt.turn_sequence = cw.turn_sequence
  WHERE cw.id = ${id})`;
