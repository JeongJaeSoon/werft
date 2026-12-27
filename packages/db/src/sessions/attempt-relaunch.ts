import { and, eq, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions } from "../schema.ts";
import { holdAttemptFence } from "./fence.ts";

/**
 * Asks that the attempt take no turn after the one it holds: its engine
 * keeps what it read when it started (an MCP server's tool list), and that
 * is no longer what a new engine would read. Only the mark is written. The
 * attempt ends its turn; at the next queued one its poll is told it is
 * handed no more (`nextInputAtomic`), so it leaves a checkpoint and goes,
 * and the claim that follows runs that turn on an engine started again.
 * With no turn queued the mark stays, and an attempt that ends idle is
 * followed by a new one all the same.
 *
 * The first time stays, and an attempt that lost its session marks nothing.
 */
export async function requestAttemptRelaunch(
  db: Database,
  input: { sessionId: string; attemptId: string },
): Promise<void> {
  const asking = and(
    eq(attempts.id, input.attemptId),
    eq(attempts.sessionId, input.sessionId),
  );
  const [attempt] = await db
    .select({ markedAt: attempts.relaunchRequestedAt })
    .from(attempts)
    .where(asking)
    .limit(1);
  if (attempt === undefined || attempt.markedAt !== null) return;
  await db.transaction(async (tx) => {
    // The session row, then the attempt row for the write: the fence's
    // order. Taken for the write before the fence's share lock, so two asks
    // of one attempt queue rather than each holding a share lock the other's
    // write waits on.
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, input.sessionId))
      .for("share");
    await tx
      .select({ id: attempts.id })
      .from(attempts)
      .where(asking)
      .for("no key update");
    if ((await holdAttemptFence(tx, input)) !== null) return;
    await tx
      .update(attempts)
      .set({
        relaunchRequestedAt: sql`COALESCE(${attempts.relaunchRequestedAt}, ${DB_NOW})`,
      })
      .where(asking);
  });
}
