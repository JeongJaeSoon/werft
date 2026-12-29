import type { AnswerChannelsRead } from "@werft-ai/contracts";
import { withFoundBefore } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { stillQueued } from "./enqueue.ts";
import type { SessionRow } from "./fence.ts";
import { recordStatus } from "./session-events.ts";

/**
 * Writes on the session, as it was read under its lock, what the input queued
 * at `sequence` changes of it. False for one that a rest on a denial set aside
 * as it was queued: that holds nothing of the session's back.
 */
export async function markInput(
  tx: Database,
  session: Pick<
    SessionRow,
    "id" | "status" | "admissionState" | "foundBySearch"
  >,
  input: {
    sequence: number;
    /** The message already had the session take work again. */
    takenOn: boolean;
    foundBySearch: AnswerChannelsRead | null;
    /** As `AcceptSessionInput.staysPrivate`, from this input on. */
    staysPrivate: boolean;
  },
): Promise<boolean> {
  const inLine = await stillQueued(
    tx,
    and(eq(turns.sessionId, session.id), eq(turns.sequence, input.sequence)),
  );
  // Queueing it settled a session that takes input (enqueueWithin). Any
  // other that failed waits on this input now, so it reads as queued.
  const revived =
    inLine &&
    !input.takenOn &&
    session.status === "failed" &&
    session.admissionState !== "active";
  await tx
    .update(sessions)
    .set({
      ...(revived ? { status: "queued" as const } : {}),
      foundBySearch: withFoundBefore(
        input.foundBySearch,
        session.foundBySearch,
      ),
      ...(input.staysPrivate ? { staysPrivate: true } : {}),
      ...(inLine ? { updatedAt: new Date() } : {}),
    })
    .where(eq(sessions.id, session.id));
  if (revived) {
    await recordStatus(tx, {
      sessionId: session.id,
      phase: "queued",
      turnRowId: null,
      now: new Date(),
    });
  }
  return inLine;
}
