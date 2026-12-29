import {
  postSessionAnswerRequestSchema,
  sessionMessageSchema,
} from "@werft-ai/contracts";
import { eq, type SQL } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  queueMessages,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import { wakeDormant } from "./dormant.ts";
import { wakeScheduler } from "./scheduler-wake.ts";
import { settleStatus } from "./session-events.ts";
import { settleRest } from "./taken-along.ts";

export type EnqueueInput = {
  sessionId: string;
  turnId?: number;
  payload: unknown;
};

function validatePayload(payload: unknown) {
  const answer = postSessionAnswerRequestSchema.safeParse(payload);
  if (answer.success) {
    return { kind: "answer", payload: answer.data } as const;
  }
  return {
    kind: "message",
    payload: sessionMessageSchema.parse(payload),
  } as const;
}

// Runs inside the caller's transaction so input, receipt and queue rows commit
// together (queue SQL shares the db transaction handle).
export async function enqueueWithin(
  tx: Database,
  input: EnqueueInput,
): Promise<number> {
  const validated = validatePayload(input.payload);
  const [inserted] = await tx
    .insert(queueMessages)
    .values({
      sessionId: input.sessionId,
      turnId: input.turnId,
      kind: validated.kind,
      payload: validated.payload,
    })
    .returning({ id: queueMessages.id });
  if (!inserted) {
    throw new Error("Failed to enqueue message");
  }
  const [session] = await tx
    .select({
      id: sessions.id,
      partition: sessions.partition,
      podId: sessions.podId,
      dormantSince: sessions.dormantSince,
    })
    .from(sessions)
    .where(eq(sessions.id, input.sessionId))
    .limit(1)
    // A turn's end comes here under its fence, which nothing may raise
    // (lockFenceRows). A caller that holds the full lock keeps it.
    .for("no key update");
  if (!session) {
    throw new Error("Session not found");
  }
  // Every turn queued comes through here, under the session's lock.
  if (input.turnId !== undefined) await settleRest(tx, session.id);
  const waits =
    input.turnId === undefined ||
    (await stillQueued(tx, eq(turns.id, input.turnId)));
  if (waits && input.turnId !== undefined && session.dormantSince !== null) {
    await wakeDormant(tx, session.id);
  }
  if (waits && session.podId === null) {
    await tx
      .insert(unassignedSessions)
      .values({ sessionId: input.sessionId, partition: session.partition })
      .onConflictDoNothing({ target: unassignedSessions.sessionId });
    await wakeScheduler(tx, "queued");
  }
  if (input.turnId !== undefined) {
    await settleStatus(tx, { sessionId: session.id, now: await dbNow(tx) });
  }
  // Told once this has committed: a worker waiting in nextInput reads the
  // queue again then rather than at its next interval. In the stored
  // spelling, which is the one its waiter is keyed by.
  if (validated.kind === "message") {
    await notifyAfterCommit(tx, "session_events", session.id);
  }
  return inserted.id;
}

/** Whether the turn `which` names waits: a rest sets one aside as it is queued. */
export async function stillQueued(
  tx: Database,
  which: SQL | undefined,
): Promise<boolean> {
  const [turn] = await tx
    .select({ status: turns.status })
    .from(turns)
    .where(which);
  return turn?.status === "queued";
}
