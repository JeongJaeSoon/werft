import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { forgetLostCheckpoints } from "../checkpoints/checkpoint-store.ts";
import * as schema from "../schema.ts";
import {
  checkpoints,
  events,
  receipts,
  sessions,
  unassignedSessions,
} from "../schema.ts";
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

async function sessionRow(sessionId: string) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("no session");
  return row;
}

async function receiptRows(ownerId: string) {
  return db
    .select()
    .from(receipts)
    .where(eq(receipts.ownerId, ownerId))
    .orderBy(asc(receipts.id));
}

async function queuedRows() {
  return db
    .select()
    .from(unassignedSessions)
    .orderBy(asc(unassignedSessions.sessionId));
}

async function lostCheckpoint(sessionId: string, revision: number) {
  await db.insert(checkpoints).values({
    sessionId,
    revision,
    manifestRef: `manifests/${sessionId}/${revision}`,
    manifestSha256: "c".repeat(64),
  });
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
  const neighbourBefore = await sessionRow(neighbour.sessionId);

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
  expect(await sessionRow(neighbour.sessionId)).toEqual(neighbourBefore);
  expect(neighbourBefore.admissionState).not.toBe("recovery_required");

  const statuses = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(eq(events.sessionId, lost.sessionId), eq(events.type, "status")),
    );
  expect(statuses.map((row) => row.payload)).toContainEqual({
    phase: "failed",
    admission_state: "recovery_required",
    reason: "checkpoint_objects_lost",
  });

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

test("giving lost checkpoints up holds a session with a restore point and clears its restore failures, and leaves a closed session and one with no restore point as they are", async () => {
  const lost = await newPartitionedSession(db, "lost");
  const closed = await newPartitionedSession(db, "closed");
  const retired = await newPartitionedSession(db, "retired");
  await db
    .update(sessions)
    .set({
      checkpointRevision: 3,
      restoreAttemptId: "attempt-restoring",
      restoreFailureCount: 2,
      restoreRetryAt: new Date("2026-12-10T00:00:00.000Z"),
      restoreFailureReason: "checkpoint read failed",
    })
    .where(eq(sessions.id, lost.sessionId));
  await db
    .update(sessions)
    .set({ checkpointRevision: 3, admissionState: "closed" })
    .where(eq(sessions.id, closed.sessionId));
  // start_fresh retired the pointer: no restore point is left.
  await db
    .update(sessions)
    .set({ checkpointRevision: 3, contextResetCheckpointRevision: 3 })
    .where(eq(sessions.id, retired.sessionId));
  for (const { sessionId, ownerId } of [lost, closed, retired]) {
    await lostCheckpoint(sessionId, 3);
    await receipt(ownerId, sessionId, "pause", "accepted");
  }
  const closedBefore = await sessionRow(closed.sessionId);
  const retiredBefore = await sessionRow(retired.sessionId);
  const closedReceipts = await receiptRows(closed.ownerId);
  const retiredReceipts = await receiptRows(retired.ownerId);

  const result = await forgetLostCheckpoints(db as never, now);

  expect(result.held).toEqual([lost.sessionId]);
  expect([...result.unchanged].sort()).toEqual(
    [closed.sessionId, retired.sessionId].sort(),
  );
  expect(await sessionRow(closed.sessionId)).toEqual(closedBefore);
  expect(await sessionRow(retired.sessionId)).toEqual(retiredBefore);
  expect(await receiptRows(closed.ownerId)).toEqual(closedReceipts);
  expect(await receiptRows(retired.ownerId)).toEqual(retiredReceipts);
  const pauseStatuses = (rows: typeof closedReceipts) =>
    rows.filter((row) => row.operation === "pause").map((row) => row.status);
  expect(pauseStatuses(closedReceipts)).toEqual(["accepted"]);
  expect(pauseStatuses(retiredReceipts)).toEqual(["accepted"]);
  expect((await queuedRows()).map((row) => row.sessionId).sort()).toEqual(
    [closed.sessionId, retired.sessionId].sort(),
  );

  expect(await sessionRow(lost.sessionId)).toMatchObject({
    admissionState: "recovery_required",
    status: "failed",
    contextResetCheckpointRevision: 3,
    restoreAttemptId: null,
    restoreFailureCount: 0,
    restoreRetryAt: null,
    restoreFailureReason: null,
  });
  expect(pauseStatuses(await receiptRows(lost.ownerId))).toEqual(["failed"]);
});
