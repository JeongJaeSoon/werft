import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import * as schema from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import {
  confirmExecutionGone,
  launchSession,
  type TestLaunch,
} from "../testing/launches.ts";
import {
  fixtureRelease,
  releaseSpecColumns,
  sessionPinColumns,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";

/**
 * Each attempt records the agent release its session named when it claimed,
 * as it records the model: the attempt runs that release to its end, so a
 * session whose release changes between attempts still says which ran each.
 */

const OWNER = testCaller(crypto.randomUUID());
const LIMITS = { storageLimitBytes: 1e15 };
const OPUS = "claude-opus-5";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(
    db,
    testSessionCatalog({
      models: [TEST_MODEL, OPUS],
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
  );
});

afterEach(async () => {
  await client.close();
});

async function queuedSession(agentReleaseId: string): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    agentReleaseId,
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return accepted.response.session_id;
}

/** A second release of the agent `earlier` belongs to, on `model`. */
async function laterRelease(earlier: string, model: string): Promise<string> {
  const [row] = await db
    .select()
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, earlier));
  if (!row) throw new Error("release vanished");
  const id = `sha256:${createHash("sha256").update(crypto.randomUUID()).digest("hex")}`;
  await db.insert(schema.agentReleases).values({
    ...row,
    id,
    runtimeConfigSnapshot: {
      ...(row.runtimeConfigSnapshot as Record<string, unknown>),
      model,
    },
    ...releaseSpecColumns({ model }),
  });
  return id;
}

/** The session's pin moved to `release`, as one statement writes it. */
async function repin(sessionId: string, release: string, model: string) {
  await db
    .update(schema.sessions)
    .set({ agentReleaseId: release, ...sessionPinColumns(model) })
    .where(eq(schema.sessions.id, sessionId));
}

const claim = (launch: TestLaunch) =>
  gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );

async function attemptRow(id: string) {
  const [row] = await db
    .select()
    .from(schema.attempts)
    .where(eq(schema.attempts.id, id));
  if (!row) throw new Error("attempt vanished");
  return row;
}

/** What the claim bound the attempt to, times as text so they compare. */
const bound = (row: typeof schema.attempts.$inferSelect) => ({
  sessionId: row.sessionId,
  executionId: row.executionId,
  leaseEpoch: row.leaseEpoch,
  executionGeneration: row.executionGeneration,
  authRevision: row.authRevision,
  startedAt: row.startedAt.toISOString(),
  model: row.model,
  agentReleaseId: row.agentReleaseId,
});

const recorded = async (id: string) => {
  const { agentReleaseId, model } = await attemptRow(id);
  return { agentReleaseId, model };
};

describe("the release an attempt ran", () => {
  test("a claim records the release its session names", async () => {
    const relA = await fixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const claimed = await claim(await launchSession(db, { sessionId }));
    expect(await recorded(claimed.attempt_id)).toEqual({
      agentReleaseId: relA,
      model: "claude-sonnet-5",
    });
  });

  test("a replay of the claim records the release the session names now, as it does the model", async () => {
    const relA = await fixtureRelease(db);
    const relB = await laterRelease(relA, OPUS);
    const sessionId = await queuedSession(relA);
    const launch = await launchSession(db, { sessionId });
    const first = await claim(launch);
    // The attempt has run nothing yet, so its replay takes the pin as it is.
    await repin(sessionId, relB, OPUS);
    const replayed = await claim(launch);
    expect(replayed.attempt_id).toBe(first.attempt_id);
    expect(await recorded(first.attempt_id)).toEqual({
      agentReleaseId: relB,
      model: "claude-opus-5",
    });
  });

  test("two attempts either side of a pin move each keep the release they claimed on", async () => {
    const relA = await fixtureRelease(db);
    const relB = await laterRelease(relA, OPUS);
    const sessionId = await queuedSession(relA);
    const firstLaunch = await launchSession(db, { sessionId });
    const first = await claim(firstLaunch);
    const firstRow = await attemptRow(first.attempt_id);

    await confirmExecutionGone(db, firstLaunch.executionId);
    // The unready exit started a restore backoff; the next claim is past it.
    await db
      .update(schema.sessions)
      .set({ restoreRetryAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(schema.sessions.id, sessionId));
    // The agent's settings are saved again: the next claim moves the pin.
    await db
      .update(schema.agents)
      .set({ activeReleaseId: relB })
      .where(eq(schema.agents.activeReleaseId, relA));
    const second = await claim(await launchSession(db, { sessionId }));

    expect(second.attempt_id).not.toBe(first.attempt_id);
    expect([
      await recorded(first.attempt_id),
      await recorded(second.attempt_id),
    ]).toEqual([
      { agentReleaseId: relA, model: "claude-sonnet-5" },
      { agentReleaseId: relB, model: "claude-opus-5" },
    ]);
    // The exit ended the first attempt; neither it nor the move rewrote what
    // the claim bound.
    expect(bound(await attemptRow(first.attempt_id))).toEqual(bound(firstRow));
  });

  test("an attempt written without the column, as an older image writes it, reads as not known", async () => {
    const relA = await fixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const id = crypto.randomUUID();
    await client.query(
      `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
         execution_generation, auth_revision, state, lease_expires_at, model)
       VALUES ($1, $2, $3, 1, 1, 0, 'allocated', now() + interval '1 minute', $4)`,
      [id, sessionId, `exec-${id}`, TEST_MODEL],
    );
    expect(await recorded(id)).toEqual({
      agentReleaseId: null,
      model: "claude-sonnet-5",
    });
  });
});
