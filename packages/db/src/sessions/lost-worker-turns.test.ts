import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { queueMessages, receipts, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { distinctFromEach } from "./context-gap.ts";
import {
  endLostWorkerTurns,
  failLostWorkerTurns,
  WORKER_OWNERSHIP_LOST_END,
} from "./execution-gone.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

// The ways a turn whose worker went away is ended and read, with more than
// one reason: nothing here may assume the reason is worker_ownership_lost.

const OWNER = testCaller("00000000-0000-4000-8000-00000000000d");
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };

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

  // An exit whose worker kept its lease fails nothing.
  const kept = await db.transaction((tx) =>
    failLostWorkerTurns(tx, { ...steps, now: new Date(), ownership: "no" }),
  );
  expect(kept).toEqual({ turns: [], end: null });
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
