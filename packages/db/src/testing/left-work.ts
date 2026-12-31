// Test fixtures only: a session whose last turn ended with work running behind
// it, as its worker reports that.
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  attempts,
  executions,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";

export async function leavesWork(
  db: Database,
  sessionId: string,
  executionId = `exec-left-${sessionId}`,
): Promise<void> {
  const attemptId = `att-left-${sessionId}`;
  await db.insert(executions).values({
    id: executionId,
    sessionId,
    backend: "local_docker",
    generation: 1,
    desiredState: "running",
    observedState: "running",
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId,
    leaseEpoch: 0,
    executionGeneration: 1,
    authRevision: 0,
    state: "ready",
    leaseExpiresAt: new Date(Date.now() + 60_000),
  });
  await db.insert(workerLaunches).values({
    executionId,
    sessionId,
    generation: 1,
    backend: "local_docker",
    claimedAttemptId: attemptId,
  });
  await db
    .update(turns)
    .set({
      status: "completed",
      attemptId,
      startedAt: sql`now()`,
      endedAt: sql`now()`,
    })
    .where(eq(turns.sessionId, sessionId));
  await db
    .update(sessions)
    .set({
      status: "idle",
      executionId,
      checkpointPendingReason: "background_writer",
      checkpointPendingAttemptId: attemptId,
    })
    .where(eq(sessions.id, sessionId));
}
