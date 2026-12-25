import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import * as schema from "../schema.ts";
import { queueMessages, receipts, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { startFreshAvailable } from "../testing/sessions.ts";
import { fixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { contextCoverage, distinctFromEach, ranAfter } from "./context-gap.ts";
import {
  endLostWorkerTurns,
  failLostWorkerTurns,
  WORKER_GONE_END,
  WORKER_OWNERSHIP_LOST_END,
} from "./execution-gone.ts";
import { startFreshOffered } from "./recovery-control.ts";

// The ways a turn whose worker went away is ended and read, with more than
// one reason: nothing here may assume the reason is worker_ownership_lost.

const OWNER = testCaller("00000000-0000-4000-8000-00000000000d");
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
// No turn here names a routine.
const NO_ROUTINES = { routineOn: async () => false };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

test("a lost worker's turn reads as none of each reason, a null reason included", async () => {
  const kept = rowsOf<{ r: string | null }>(
    await db.execute(sql`
      SELECT r FROM (VALUES (NULL::text), ('lost_a'), ('lost_b'), ('other')) AS v(r)
      WHERE ${distinctFromEach(sql`r`, ["lost_a", "lost_b"])}
      ORDER BY r NULLS FIRST`),
  ).map((row) => row.r);
  expect(kept).toEqual([null, "other"]);
  // One reason is written as before, so the statements keep their text.
  const { sql: text, params } = new PgDialect().sqlToQuery(
    distinctFromEach(sql`ran.terminal_reason`, ["worker_ownership_lost"]),
  );
  expect({ text, params }).toEqual({
    text: "ran.terminal_reason IS DISTINCT FROM $1",
    params: ["worker_ownership_lost"],
  });
});

/** A session whose first turn was accepted, with `more` inputs behind it. */
async function sessionWithTurns(more: number) {
  const inputs = createPostgresSessionUnitOfWork(db);
  const created = await inputs.acceptInputAtomic({
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    repository: {
      id: "app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    message: "turn 1",
    limits: LIMITS,
  });
  if (created.outcome !== "accepted") throw new Error(created.outcome);
  const sessionId = created.response.session_id;
  for (let turn = 2; turn <= more + 1; turn += 1) {
    const appended = await inputs.appendInputAtomic({
      principal: OWNER,
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: `turn ${turn}`,
      limits: LIMITS,
    });
    if (appended.outcome !== "accepted") throw new Error(appended.outcome);
  }
  return sessionId;
}

test("which exits fail their open turns, and as what: the lost lease first, then whether a person asked for the stop", async () => {
  expect(WORKER_GONE_END).toEqual({
    reason: "worker_gone",
    message:
      "the worker went away before the turn was finalized; the session goes on from its last checkpoint",
  });
  const sessionId = await sessionWithTurns(0);
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  const revokedAt = new Date();
  const TABLE = [
    ["lost", "active", null, "worker_ownership_lost"],
    // The worker's own word settles it, whatever a person asked since.
    ["lost", "stopping", revokedAt, "worker_ownership_lost"],
    ["no", "active", null, "worker_gone"],
    ["no", "pausing", null, "worker_gone"],
    ["no", "resuming", null, "worker_gone"],
    ["no", "stopping", null, null],
    ["no", "closing", null, null],
    ["no", "closed", null, null],
    ["no", "active", revokedAt, null],
  ] as const;
  const picked: (string | null)[] = [];
  for (const [ownership, admissionState, executionRevokedAt] of TABLE) {
    const { end } = await db.transaction((tx) =>
      failLostWorkerTurns(tx, {
        session: { ...row, admissionState, executionRevokedAt },
        now: new Date(),
        ownership,
        requesters: NO_ROUTINES,
        controlResults: [],
        settlePushIntents: async () => {},
      }),
    );
    picked.push(end?.reason ?? null);
  }
  expect(picked).toEqual(TABLE.map((row) => row[3]));
});

// start_fresh retired the session's checkpoints at turn 1. Turn 2 then ran
// and ended failed with `reason`; turn 3 was left unknown.
async function resetThenFailedThenUnknown(reason: string | null) {
  const sessionId = await sessionWithTurns(2);
  const deliveredAt = new Date();
  await db
    .update(turns)
    .set({ status: "completed", deliveryStartedAt: deliveredAt })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  await db
    .update(turns)
    .set({
      status: "failed",
      terminalReason: reason,
      deliveryStartedAt: deliveredAt,
    })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
  await db
    .update(turns)
    .set({
      status: "outcome_unknown",
      outcomeUnknown: true,
      terminalReason: "execution_gone",
      deliveryStartedAt: deliveredAt,
    })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 3)));
  await db
    .update(sessions)
    .set({
      status: "failed",
      admissionState: "recovery_required",
      checkpointRevision: 0,
      contextResetCheckpointRevision: 0,
      contextResetTurnSequence: 1,
    })
    .where(eq(sessions.id, sessionId));
  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!session) throw new Error("session vanished");
  const [offer] = await db
    .select({ offered: startFreshOffered })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 3)));
  return {
    ranAfterReset: await ranAfter(db, sessionId, 1),
    lastRanTurn: (await contextCoverage(db, session)).lastRanTurn,
    startFreshOffered: offer?.offered,
    startFreshAvailable: await startFreshAvailable(db, sessionId),
  };
}

// Every cut-off turn reads the same in the three places that ask whether a
// turn ran: the coverage a context gap is judged on, the turns a start_fresh
// did not write off, and the notice's offer of start_fresh.
const NOT_RUN = {
  ranAfterReset: false,
  lastRanTurn: 1,
  startFreshOffered: true,
  startFreshAvailable: true,
};
const RAN = {
  ranAfterReset: true,
  lastRanTurn: 2,
  startFreshOffered: false,
  startFreshAvailable: false,
};

test.each([
  ["worker_ownership_lost", NOT_RUN],
  ["worker_gone", NOT_RUN],
  ["emergency_stopped", NOT_RUN],
  ["turn_stalled", RAN],
  [null, RAN],
] as const)(
  "a failed turn that ended as %p after a start_fresh: whether it counts as a turn that ran",
  async (reason, expected) => {
    expect(await resetThenFailedThenUnknown(reason)).toEqual(expected);
  },
);

test("after a start_fresh, a turn an emergency stop cut off does not keep the next unknown turn from start_fresh", async () => {
  // The scene: start_fresh retired the checkpoints, an admin's emergency stop
  // then cut turn 2 off, and turn 3 ended unknown. Nothing ran that a
  // checkpoint would have to cover, so the thread's notice offers
  // [start fresh] in place of an operator's decision on turn 3.
  const read = await resetThenFailedThenUnknown("emergency_stopped");
  expect(read.startFreshOffered).toBe(true);
  expect(read.startFreshAvailable).toBe(true);
  // A turn that failed any other way did run, and holds the offer back.
  const other = await resetThenFailedThenUnknown("error");
  expect(other.startFreshOffered).toBe(false);
  expect(other.startFreshAvailable).toBe(false);
});

test("a lost worker's turn ends with the reason and words it is given", async () => {
  expect(WORKER_OWNERSHIP_LOST_END).toEqual({
    reason: "worker_ownership_lost",
    message:
      "the worker lost its lease before the turn was finalized; the session goes on from its last checkpoint",
  });
  const created = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    repository: {
      id: "app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    message: "turn 1",
    limits: LIMITS,
  });
  if (created.outcome !== "accepted") throw new Error(created.outcome);
  const sessionId = created.response.session_id;
  await db
    .update(turns)
    .set({ status: "running" })
    .where(eq(turns.sessionId, sessionId));
  const queued = () =>
    db
      .select({ kind: queueMessages.kind })
      .from(queueMessages)
      .where(eq(queueMessages.sessionId, sessionId));
  expect((await queued()).length).toBe(1);
  const steps = {
    sessionId,
    controlResults: [],
    settlePushIntents: async () => {},
  };

  // An exit that ends a stop a person asked for fails nothing.
  const { sessionId: _, ...picked } = steps;
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  const kept = await db.transaction((tx) =>
    failLostWorkerTurns(tx, {
      ...picked,
      session: { ...row, admissionState: "stopping", executionRevokedAt: null },
      now: new Date(),
      ownership: "no",
      requesters: NO_ROUTINES,
    }),
  );
  expect(kept).toEqual({ turns: [], end: null, retry: null, passedOver: [] });
  expect((await queued()).length).toBe(1);

  const lost = await db.transaction((tx) =>
    endLostWorkerTurns(tx, {
      ...steps,
      now: new Date(),
      end: { reason: "lost_b", message: "the worker went away" },
    }),
  );

  expect(lost.map((turn) => turn.sequence)).toEqual([1]);
  expect(
    await db
      .select({ status: turns.status, terminalReason: turns.terminalReason })
      .from(turns)
      .where(eq(turns.sessionId, sessionId)),
  ).toEqual([{ status: "failed", terminalReason: "lost_b" }]);
  expect(
    await db
      .select({ status: receipts.status, error: receipts.error })
      .from(receipts)
      .where(sql`${receipts.targetRef}->>'session_id' = ${sessionId}`),
  ).toEqual([
    {
      status: "failed",
      error: { code: "WORKER_OWNERSHIP_LOST", message: "the worker went away" },
    },
  ]);
  expect(await queued()).toEqual([]);
});
