import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { turns, workerLaunches } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession, sessionClaim } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

const OWNER = testCaller(crypto.randomUUID());
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

test("the first hand-out says when the turn was queued; a redelivery does not", async () => {
  const worker = await claimedSession(db, gateway, OWNER);
  const first = await gateway.nextInput(worker.principal, worker.scope);
  const again = await gateway.nextInput(worker.principal, worker.scope);

  const [row] = await db
    .select({ createdAt: turns.createdAt })
    .from(turns)
    .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 1)));
  expect(first.input?.queued_at).toBe(row?.createdAt.toISOString());
  // The wait ends where the turn was first handed out, on the same clock.
  expect(
    Date.parse(first.input?.delivery_started_at ?? "") >=
      Date.parse(first.input?.queued_at ?? ""),
  ).toBe(true);
  expect(again.input?.turn_id).toBe(first.input?.turn_id);
  expect(again.input?.queued_at).toBeUndefined();
});

// The executions row is written by the claim itself, so its created_at would
// draw a bar of almost nothing; the launch row is written when the slot is.
test("the claim says when its launch was reserved", async () => {
  const { claimed, executionId } = await sessionClaim(db, gateway, OWNER);
  const [launch] = await db
    .select({ createdAt: workerLaunches.createdAt })
    .from(workerLaunches)
    .where(eq(workerLaunches.executionId, executionId));
  expect(claimed.launched_at).toBe(launch?.createdAt.toISOString());
});

for (const skewMs of [-60_000, 60_000]) {
  test(`the wait is measured on the database clock with the API's ${skewMs} ms off`, async () => {
    const worker = await claimedSession(db, gateway, OWNER);
    const skewed = testWorkerGateway(db, CATALOG, {
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 60_000,
        sleep: async () => {},
        now: () => new Date(Date.now() + skewMs),
      },
    });
    const { input } = await skewed.nextInput(worker.principal, worker.scope);

    const [row] = await db
      .select({ startedAt: turns.deliveryStartedAt })
      .from(turns)
      .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 1)));
    expect(input?.delivery_started_at).toBe(row?.startedAt?.toISOString());
    const waitMs =
      Date.parse(input?.delivery_started_at ?? "") -
      Date.parse(input?.queued_at ?? "");
    expect(waitMs).toBeGreaterThanOrEqual(0);
    expect(waitMs).toBeLessThan(10_000);
  });
}
