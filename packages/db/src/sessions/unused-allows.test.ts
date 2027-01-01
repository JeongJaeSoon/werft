import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ParkedDelivery } from "@werft-ai/contracts";
import {
  createPendingRequestService,
  unusedAllowNoticeText,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  pendingRequests,
  slackOutbox,
  turnContinuations,
  turns,
} from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { newWorkspaceAdmin } from "../testing/people.ts";
import { databasePolicy } from "../testing/policy.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession } from "../testing/sessions.ts";
import { sampleAppSessionCatalog } from "../testing/spec-pins.ts";
import { parkDueRequests } from "./timed-park.ts";

// People allowed calls of a parked turn, and the turn that went on with the
// allows is what the worker reports on.

const SUBAGENT = "a1b2c3d4e5f60718";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

/** Two calls of a parked turn allowed, and the worker that runs the next. */
async function carriedOn() {
  const owner = await newWorkspaceAdmin(db);
  const gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
      timedPark: async () => ({
        parkAfterMs: 300_000,
        parkedTtlMs: 604_800_000,
      }),
    },
  });
  const first = await claimedSession(db, gateway, owner);
  const { sessionId } = first;
  await fixtureSessionThread(db, sessionId);
  const asked = await gateway.nextInput(first.principal, first.scope);
  if (!asked.input) throw new Error("no input delivered");
  const scope = { ...first.scope, turn_id: asked.input.turn_id };
  const requestIds: string[] = [];
  for (const subagent of [{ subagent: SUBAGENT }, {}]) {
    const requestId = `req_${randomUUID()}`;
    requestIds.push(requestId);
    await gateway.registerPending(first.principal, {
      ...scope,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: {
        kind: "permission",
        tool: "Bash",
        input: { command: "ls" },
        ...subagent,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: `sessions/${sessionId}/checkpoints/0000000000/${scope.attempt_id}/${randomUUID().replaceAll("-", "")}/manifest.json`,
        manifest_sha256: "c".repeat(64),
        answers_through: 0,
      },
      timed_park: true,
    });
  }
  await db
    .update(pendingRequests)
    .set({ parkAt: new Date(Date.now() - 1_000) })
    .where(eq(pendingRequests.sessionId, sessionId));
  await parkDueRequests(db, { limit: 100, dryRun: false });
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: first.executionId,
    now: new Date(),
  });
  for (const requestId of requestIds) {
    await createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    }).answer(owner, sessionId, {
      idempotencyKey: randomUUID(),
      body: { request_id: requestId, kind: "permission", decision: "allow" },
    });
  }

  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  const worker = workerOf(claimed, launch.executionId);
  if (claimed.restore === null) throw new Error("nothing to restore");
  await gateway.ready(worker.principal, {
    ...worker.scope,
    restored_revision: claimed.restore.revision,
  });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no carrying turn");
  const turnId = next.input.turn_id;
  return {
    sessionId,
    requestIds,
    report: (outcome: ParkedDelivery["outcome"], ids = requestIds) =>
      gateway.pendingControl(worker.principal, {
        ...worker.scope,
        answers_after: 0,
        settled: [],
        delivered: ids.map((id) => ({ request_id: id, outcome })),
      }),
    finish: () =>
      gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: turnId,
        finalize_key: `${worker.scope.attempt_id}:${turnId}`,
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: null,
      }),
  };
}

async function told(sessionId: string) {
  const stages = await db
    .select({
      requestIds: sql<string[]>`${events.payload}->'request_ids'`,
      turnId: events.turnId,
    })
    .from(events)
    .where(
      and(
        eq(events.sessionId, sessionId),
        sql`${events.payload}->>'subtype' = 'input_wait'`,
        sql`${events.payload}->>'stage' = 'unused'`,
      ),
    );
  const lines = await db
    .select({ text: sql<string>`${slackOutbox.body}->>'text'` })
    .from(slackOutbox)
    .where(
      and(
        eq(slackOutbox.sessionId, sessionId),
        sql`${slackOutbox.dedupeKey} LIKE 'allow-unused:%'`,
      ),
    )
    .orderBy(asc(slackOutbox.createdAt));
  return { stages, lines: lines.map((line) => line.text) };
}

const NOTHING = { stages: [], lines: [] };

describe("allows of a parked turn the turn that went on with them never used", () => {
  test("the turn that goes on is told which subagent made which call, and to wake it", async () => {
    const { sessionId } = await carriedOn();
    const [carrying] = await db
      .select({ message: turns.message })
      .from(turnContinuations)
      .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
      .where(eq(turns.sessionId, sessionId));
    expect(carrying?.message).toContain(
      `- The Bash call of your subagent ${SUBAGENT}: allowed.`,
    );
    expect(carrying?.message).toContain("- Your Bash call: allowed.");
    expect(carrying?.message).toContain("SendMessage");
  });

  test("once it is over, its events name the calls and the thread is told once, however often the worker reports", async () => {
    const { sessionId, requestIds, report, finish } = await carriedOn();
    await finish();
    expect(await told(sessionId)).toEqual(NOTHING);

    await report("grant_unused");
    await report("grant_unused");

    const { stages, lines } = await told(sessionId);
    const [carrying] = await db
      .select({ id: turnContinuations.turnId })
      .from(turnContinuations)
      .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
      .where(eq(turns.sessionId, sessionId));
    expect(stages).toHaveLength(1);
    expect(stages[0]?.turnId).toBe(carrying?.id ?? -1);
    expect([...(stages[0]?.requestIds ?? [])].sort()).toEqual(
      [...requestIds].sort(),
    );
    expect(lines).toHaveLength(1);
    expect(
      (["ko", "en", "ja"] as const).map((locale) =>
        lines[0]?.includes(unusedAllowNoticeText(locale)),
      ),
    ).toContain(true);
  });

  test("names only the call that did not run", async () => {
    const { sessionId, requestIds, report, finish } = await carriedOn();
    await report("grant_consumed", requestIds.slice(0, 1));
    await finish();
    await report("grant_unused", requestIds.slice(1));
    expect(
      (await told(sessionId)).stages.map((stage) => stage.requestIds),
    ).toEqual([requestIds.slice(1)]);
  });

  test("says nothing of calls that ran, or while the turn still runs", async () => {
    const ran = await carriedOn();
    await ran.report("grant_consumed");
    await ran.finish();
    expect(await told(ran.sessionId)).toEqual(NOTHING);

    const running = await carriedOn();
    await running.report("grant_unused");
    expect(await told(running.sessionId)).toEqual(NOTHING);
  });
});
