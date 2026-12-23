import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { type GiveWarmInput, WARM_BOOT_GENERATION } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSchedulerStore } from "../index.ts";
import * as schema from "../schema.ts";
import {
  agents,
  attempts,
  checkpoints,
  executions,
  installationConfig,
  launchPlans,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import {
  confirmExecutionGone,
  planLaunchFor,
  TEST_QUEUE,
} from "../testing/launches.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
const WARMED_AT = new Date("2026-12-20T00:00:00Z");
const GIVEN_AT = new Date("2026-12-20T00:05:00Z");
const ENGINE = {
  engine: "claude",
  sdkVersion: "0.3.1",
  cliVersion: "2.1.1",
  profileDigestScheme: 1,
};
const SPEC = {
  backend: "kubernetes" as const,
  image: "sha256:worker",
  imageRuntime: ENGINE,
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: () =>
      Promise.reject(new Error("these tests take no pass lock")),
  });
});

afterEach(async () => {
  await client.close();
});

/** A warm worker's launch, up and holding a credential. */
async function warmUp(
  over: Partial<Parameters<typeof store.reserveWarm>[0]> = {},
): Promise<string> {
  const launch = await store.reserveWarm({
    ...SPEC,
    now: WARMED_AT,
    runtime: "standard",
    warmSeats: 10,
    slotLimit: 10,
    ...over,
  });
  if (!launch) throw new Error("no warm launch reserved");
  await store.issueBootstrapNonce({
    executionId: launch.executionId,
    generation: WARM_BOOT_GENERATION,
  });
  return launch.executionId;
}

async function sessionInLine(
  over: Partial<typeof sessions.$inferInsert> = {},
  plan = (id: string): PromiseLike<unknown> => planLaunchFor(db, id),
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: "owner-a",
    repoUrl: "https://example.invalid/repo.git",
    branch: `session/${id}`,
    ...over,
  });
  await db
    .insert(unassignedSessions)
    .values({ sessionId: id, partition: over.partition ?? "default" });
  await plan(id);
  return id;
}

const reserveFor = (sessionId: string, slotLimit = 10) =>
  store.reserveLaunch({
    ...SPEC,
    now: WARMED_AT,
    queue: TEST_QUEUE,
    sessionId,
    slotLimit,
  });

/** A session in line again after a worker of its own has come and gone. */
async function sessionBackInLine(
  checkpointRevision: number | null,
): Promise<string> {
  const id = await sessionInLine();
  const first = await reserveFor(id);
  if (!first) throw new Error("no launch reserved");
  await confirmExecutionGone(db, first.executionId, WARMED_AT);
  await db
    .update(sessions)
    .set({ checkpointRevision })
    .where(eq(sessions.id, id));
  await db
    .insert(unassignedSessions)
    .values({ sessionId: id })
    .onConflictDoNothing();
  return id;
}

const give = (sessionId: string, over: Partial<GiveWarmInput> = {}) =>
  store.giveWarm({
    ...SPEC,
    launchPlan: { installed: { standard: true, highest: false } },
    now: GIVEN_AT,
    queue: TEST_QUEUE,
    sessionId,
    ...over,
  });

const launchOf = async (executionId: string) =>
  (
    await db
      .select()
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, executionId))
  )[0];

describe("giving a session a warm worker", () => {
  test("both rows become the session's next launch, reserved when it was given", async () => {
    const executionId = await warmUp();
    const sessionId = await sessionInLine();
    const before = await launchOf(executionId);

    const given = await give(sessionId);

    expect(given).toMatchObject({
      executionId,
      generation: 1,
      sessionId,
      runtime: "standard",
      image: SPEC.image,
      resources: SPEC.resources,
      warm: true,
    });
    const [plan] = await db
      .select()
      .from(launchPlans)
      .where(eq(launchPlans.sessionId, sessionId));
    const launch = await launchOf(executionId);
    expect(launch).toMatchObject({
      generation: 1,
      planId: plan?.id,
      queueOwner: TEST_QUEUE.owner,
      queueSource: TEST_QUEUE.source,
      sessionId,
      slotReservedAt: GIVEN_AT,
      warm: true,
    });
    // The credential its worker already holds is the one it claims by.
    expect(launch?.nonceHash).not.toBeNull();
    expect(launch?.nonceHash).toEqual(before?.nonceHash);
    expect(launch?.createdAt.getTime()).toBeGreaterThan(
      before?.createdAt.getTime() as number,
    );
    expect(plan?.workerLaunchId).toBe(executionId);
    const [execution] = await db.select().from(executions);
    expect(execution).toMatchObject({
      generation: 1,
      launchOperationId: given?.operationId,
      sessionId,
    });
    const [session] = await db.select().from(sessions);
    expect(session?.executionId).toBe(executionId);
  });

  test("it is given with no execution slot free, and holds one from then on", async () => {
    const executionId = await warmUp();
    expect(await reserveFor(await sessionInLine(), 1)).not.toBeNull();
    const next = await sessionInLine();
    expect(await reserveFor(next, 1)).toBeNull();

    expect(await give(next)).toMatchObject({ executionId });

    const { activeExecutionCount } = await store.inspectDemand({ limit: 10 });
    expect(activeExecutionCount).toBe(2);
    expect(await store.listActiveExecutions(SPEC.backend)).toContainEqual(
      expect.objectContaining({ executionId, generation: 1, warm: true }),
    );
  });

  test("one worker goes to one session, and a session with a launch takes none", async () => {
    await warmUp();
    const [a, b] = [await sessionInLine(), await sessionInLine()];

    expect(await give(a)).not.toBeNull();
    expect(await give(b)).toBeNull();
    await db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, b));
    await warmUp();
    expect(await give(a)).toBeNull();
  });

  test("one whose worker already asked goes before one still starting", async () => {
    await warmUp();
    const asked = await warmUp();
    await db
      .update(workerLaunches)
      .set({ warmFirstPolledAt: WARMED_AT })
      .where(eq(workerLaunches.executionId, asked));

    expect(await give(await sessionInLine())).toMatchObject({
      executionId: asked,
    });
  });

  test("once given it is no longer retired as a warm one", async () => {
    const executionId = await warmUp();
    await give(await sessionInLine());

    expect(await store.retireWarm(executionId)).toBe(false);
  });
});

describe("which session may take one: its files must not be on its volume alone", () => {
  test("one that never launched", async () => {
    await warmUp();
    expect(await give(await sessionInLine())).toMatchObject({ generation: 1 });
  });

  test("one whose checkpoint restores it", async () => {
    await warmUp();
    const sessionId = await sessionBackInLine(1);
    expect(await give(sessionId)).toMatchObject({ generation: 2 });
  });

  test("not one that launched and has no checkpoint: it launches on its own volume", async () => {
    await warmUp();
    const sessionId = await sessionBackInLine(null);

    expect(await give(sessionId)).toBeNull();
    expect(await reserveFor(sessionId)).toMatchObject({ generation: 2 });
  });

  describe("one whose own volume can be gone on from as it is", () => {
    async function sessionWithSealedVolume(image = SPEC.image) {
      const sessionId = await sessionBackInLine(0);
      const manifestSha256 = "a".repeat(64);
      const [execution] = await db
        .select()
        .from(executions)
        .where(eq(executions.sessionId, sessionId));
      const attemptId = crypto.randomUUID();
      await db.insert(attempts).values({
        authRevision: 0,
        executionGeneration: 1,
        executionId: execution?.id as string,
        id: attemptId,
        leaseEpoch: 1,
        leaseExpiresAt: WARMED_AT,
        sessionId,
        startedAt: WARMED_AT,
        state: "exited",
      });
      await db.insert(checkpoints).values({
        manifestRef: `manifests/${sessionId}/0`,
        manifestSha256,
        revision: 0,
        sessionId,
      });
      await db
        .update(sessions)
        .set({
          workspaceStamp: {
            attemptId,
            fingerprint: "f",
            image,
            manifestSha256,
            nonce: "n",
            revision: 0,
            sessionRevision: 0,
          },
        })
        .where(eq(sessions.id, sessionId));
      return sessionId;
    }

    test("takes none unless told to leave its volume", async () => {
      await warmUp();
      const sessionId = await sessionWithSealedVolume();

      expect(await give(sessionId)).toBeNull();
      expect(await give(sessionId, { leaveVolume: true })).toMatchObject({
        generation: 2,
        warm: true,
      });
    });

    test("takes one where its worker would not go on from it: another image, a session stopped since, or reuse switched off", async () => {
      await warmUp();
      await warmUp();
      await warmUp();
      expect(
        await give(await sessionWithSealedVolume("sha256:older")),
      ).not.toBeNull();

      const stopped = await sessionWithSealedVolume();
      await db
        .update(sessions)
        .set({ revision: 1 })
        .where(eq(sessions.id, stopped));
      expect(await give(stopped)).not.toBeNull();

      const sessionId = await sessionWithSealedVolume();
      await db
        .insert(installationConfig)
        .values({ key: "workspace_reuse", value: false });
      expect(await give(sessionId)).not.toBeNull();
    });

    test("told to leave it, a session with no checkpoint still takes none", async () => {
      await warmUp();
      const sessionId = await sessionBackInLine(null);
      expect(await give(sessionId, { leaveVolume: true })).toBeNull();
    });
  });
});

describe("a warm worker that runs something else is not given", () => {
  const refusals: Record<string, Partial<Parameters<typeof warmUp>[0]>> = {
    runtime: { runtime: "default" },
    image: { image: "sha256:other" },
    "image runtime": { imageRuntime: { ...ENGINE, cliVersion: "2.1.2" } },
    resources: { resources: { ...SPEC.resources, cpus: 2 } },
    backend: { backend: "local_docker" },
  };
  for (const [field, over] of Object.entries(refusals)) {
    test(`another ${field}`, async () => {
      await warmUp(over);
      const sessionId = await sessionInLine();
      expect(await give(sessionId)).toBeNull();

      // Nothing was written for the session, so a matching one still goes.
      await db
        .delete(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, sessionId));
      const executionId = await warmUp();
      await db.insert(unassignedSessions).values({ sessionId });
      expect(await give(sessionId)).toMatchObject({ executionId });
    });
  }

  test("another partition", async () => {
    await warmUp();
    expect(
      await give(await sessionInLine({ partition: "p-other" })),
    ).toBeNull();
  });

  test("docker, in the runtime a docker plan asks for", async () => {
    const installed = { standard: true, highest: true, docker: true };
    await warmUp({ runtime: "highest" });
    const agentReleaseId = await makeFixtureRelease(db);
    const { agentId } = await releaseAgent(db, agentReleaseId);
    await db
      .update(agents)
      .set({ dockerPolicy: "repository", securityLevel: "highest" })
      .where(eq(agents.id, agentId));
    const planned = (docker: boolean) =>
      sessionInLine({ agentReleaseId, ...sessionPinColumns() }, (sessionId) =>
        db.insert(launchPlans).values({
          sessionId,
          agentId,
          agentLevel: "highest",
          outcome: "launch",
          level: "highest",
          runtime: "highest",
          decidedBy: "agent_setting",
          installedStandard: true,
          installedHighest: true,
          installedDocker: true,
          dockerPolicy: "repository",
          dockerRequested: docker,
          docker,
        }),
      );

    const asks = await planned(true);
    expect(await give(asks, { launchPlan: { installed } })).toBeNull();
    const plain = await planned(false);
    expect(await give(plain, { launchPlan: { installed } })).not.toBeNull();
  });
});

describe("a warm worker that cannot claim any more is not given", () => {
  test("its credential ran out", async () => {
    const executionId = await warmUp();
    await db
      .update(workerLaunches)
      .set({ nonceExpiresAt: new Date(0) })
      .where(eq(workerLaunches.executionId, executionId));

    expect(await give(await sessionInLine())).toBeNull();
  });

  test("it never got one: its resource is not created yet", async () => {
    await store.reserveWarm({
      ...SPEC,
      now: WARMED_AT,
      runtime: "standard",
      warmSeats: 1,
      slotLimit: 10,
    });

    expect(await give(await sessionInLine())).toBeNull();
  });

  test("it was asked to go", async () => {
    await store.retireWarm(await warmUp());

    expect(await give(await sessionInLine())).toBeNull();
  });
});
