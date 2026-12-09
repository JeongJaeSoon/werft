import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { events, receipts, sessions, unassignedSessions } from "../schema.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { holdForLostCheckpoints } from "./lost-checkpoints.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

const now = new Date("2026-12-09T00:00:00.000Z");

async function receipt(
  ownerId: string,
  sessionId: string,
  operation: string,
  status: "accepted" | "succeeded",
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(receipts).values({
    id,
    ownerId,
    operation,
    targetRef: { session_id: sessionId },
    status,
  });
  return id;
}

test("a lost restore point fails only this session's open pause, close and resume receipts and takes it off the unassigned queue", async () => {
  const lost = await newPartitionedSession(db, "lost");
  const neighbour = await newPartitionedSession(db, "neighbour");
  await db
    .update(sessions)
    .set({ checkpointRevision: 3, checkpointFallbackRevision: 2 })
    .where(eq(sessions.id, lost.sessionId));
  const failing = [
    await receipt(lost.ownerId, lost.sessionId, "pause", "accepted"),
    await receipt(lost.ownerId, lost.sessionId, "close", "accepted"),
    await receipt(lost.ownerId, lost.sessionId, "resume", "accepted"),
  ];
  const kept = [
    await receipt(lost.ownerId, lost.sessionId, "pause", "succeeded"),
    await receipt(lost.ownerId, lost.sessionId, "interrupt", "accepted"),
    await receipt(neighbour.ownerId, neighbour.sessionId, "pause", "accepted"),
    await receipt(neighbour.ownerId, neighbour.sessionId, "resume", "accepted"),
  ];
  const [before] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, lost.sessionId));
  if (!before) throw new Error("no session");

  await db.transaction((tx) => holdForLostCheckpoints(tx, before, now));

  const statusOf = async (id: string) => {
    const [row] = await db
      .select({ status: receipts.status, error: receipts.error })
      .from(receipts)
      .where(eq(receipts.id, id));
    return row;
  };
  for (const id of failing) {
    expect(await statusOf(id)).toEqual({
      status: "failed",
      error: {
        code: "RECOVERY_REQUIRED",
        message:
          "the object store lost the session's checkpoints; an operator recovery decision is required",
      },
    });
  }
  expect(await statusOf(kept[0] as string)).toEqual({
    status: "succeeded",
    error: null,
  });
  for (const id of kept.slice(1)) {
    expect(await statusOf(id)).toEqual({ status: "accepted", error: null });
  }

  const queued = await db
    .select({ sessionId: unassignedSessions.sessionId })
    .from(unassignedSessions)
    .orderBy(asc(unassignedSessions.sessionId));
  expect(queued).toEqual([{ sessionId: neighbour.sessionId }]);

  const [after] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, lost.sessionId));
  expect(after).toMatchObject({
    revision: before.revision + 1,
    status: "failed",
    admissionState: "recovery_required",
    checkpointRevision: 3,
    contextResetCheckpointRevision: 3,
    checkpointFallbackRevision: null,
    checkpointRestoreAttemptId: null,
  });
  const [untouched] = await db
    .select({ admissionState: sessions.admissionState })
    .from(sessions)
    .where(eq(sessions.id, neighbour.sessionId));
  expect(untouched?.admissionState).not.toBe("recovery_required");

  const [system] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(eq(events.sessionId, lost.sessionId), eq(events.type, "system")),
    );
  expect(system?.payload).toEqual({
    type: "system",
    subtype: "checkpoint_objects_lost",
    retired_checkpoint_revision: 3,
  });
});
