import { MCP_ACCOUNT_ASK_OPEN_FOR_MS } from "@werft-ai/platform";
import { and, eq, lte, or, sql } from "drizzle-orm";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { mcpConnectionWaits as waits } from "../../schema.ts";

/**
 * Keeps that a turn stopped for want of an account of the server, for a day
 * from now: once for a turn and server, however often a call was refused.
 */
export async function insertConnectionWait(
  tx: Database,
  wait: {
    serverId: string;
    sessionId: string;
    turn: number;
    requesterUserId: string;
    /** Whose connection had ended; null when there was none to use. */
    account: "own" | "agent" | "workspace" | null;
  },
): Promise<void> {
  await tx
    .insert(waits)
    .values({
      id: crypto.randomUUID(),
      serverId: wait.serverId,
      sessionId: wait.sessionId,
      turnSequence: wait.turn,
      requesterUserId: wait.requesterUserId,
      account: wait.account,
      since: DB_NOW,
      expiresAt: sql`${DB_NOW} + make_interval(secs => ${MCP_ACCOUNT_ASK_OPEN_FOR_MS / 1000})`,
    })
    .onConflictDoNothing();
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

/**
 * Takes a wait up. The turn's others end with it: the work goes on whole, and
 * waits anew for a server it still lacks.
 */
export async function takeUpConnectionWait(
  tx: Database,
  wait: { id: string; sessionId: string; turn: number },
): Promise<void> {
  await tx
    .update(waits)
    .set({
      state: sql`CASE WHEN ${waits.id} = ${wait.id}::uuid THEN 'going_on' ELSE 'ended' END`,
    })
    .where(
      and(
        eq(waits.sessionId, wait.sessionId),
        eq(waits.turnSequence, wait.turn),
        eq(waits.state, "waiting"),
      ),
    );
}

/** Nothing is to come of the wait any more. */
export async function endConnectionWait(
  tx: Database,
  id: string,
): Promise<void> {
  await tx.update(waits).set({ state: "ended" }).where(eq(waits.id, id));
}
