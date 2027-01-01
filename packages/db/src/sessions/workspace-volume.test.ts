import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { WORKSPACE_STARTED_OVER_SUBTYPE } from "@werft-ai/contracts";
import { WARM_BOOT_GENERATION, type WorkerGateway } from "@werft-ai/platform";
import {
  restoreRefusedReason,
  unsupportedFeaturesReason,
} from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { forgetLostCheckpoints } from "../checkpoints/checkpoint-store.ts";
import {
  createPostgresSchedulerStore,
  createPostgresSessionControl,
  createPostgresSessionStops,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  events,
  executions,
  launchPlans,
  sessions,
  workerLaunches,
} from "../schema.ts";
import {
  deliverTurn,
  finalizeTurn,
  finishTurn,
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { launchSession, TEST_QUEUE } from "../testing/launches.ts";
import {
  claimedSession,
  firstInput,
  moveToPartition,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { RUNTIME_RETIRED_REASON } from "./restore-failures.ts";

// A turn in a warm seat runs on a volume that goes with its Pod, so the
// session's own volume is behind its workspace from then on. Nothing may take
// what that volume holds for the workspace, whichever way the session goes on
// without its conversation.

const SPEC = {
  backend: "local_docker" as const,
  image: "sha256:worker",
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};
const INSTALLED = { installed: { standard: true, highest: false } };
const CARRIES = { workspace_restore: true, workspace_stale: true } as const;

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let store: ReturnType<typeof createPostgresSchedulerStore>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: () =>
      Promise.reject(new Error("these tests take no pass lock")),
  });
});

afterEach(async () => {
  await client.close();
});

type Session = { id: string; ownerId: string };

async function rowOf({ id }: Session) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (!row) throw new Error("session vanished");
  return row;
}

const send = ({ id, ownerId }: Session) =>
  sendInput(db, { ownerId }, id, "go on");

const gone = (executionId: string) =>
  createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId,
    now: new Date(),
  });

/** A session whose first turn ran on its own volume, saved as revision 0. */
async function ranOnItsOwnVolume(): Promise<Session> {
  const ownerId = crypto.randomUUID();
  const worker = await claimedSession(db, gateway, { ownerId });
  await finishTurn(gateway, worker, await deliverTurn(gateway, worker));
  await gone(worker.executionId);
  return { id: worker.sessionId, ownerId };
}

/** What `giveWarm` answers for the session, with a warm worker up for it. */
async function giveWarm(session: Session, leaveVolume = false) {
  const warm = await store.reserveWarm({
    ...SPEC,
    now: new Date(),
    runtime: "standard",
    warmSeats: 10,
    slotLimit: 10,
  });
  if (!warm) throw new Error("no warm launch reserved");
  const boot = {
    executionId: warm.executionId,
    generation: WARM_BOOT_GENERATION,
  };
  const nonce = await store.issueBootstrapNonce(boot);
  await moveToPartition(db, session.id, "default");
  const [agent] = await db.select().from(agents);
  await db
    .insert(launchPlans)
    .values({
      sessionId: session.id,
      outcome: "launch",
      level: "standard",
      runtime: "standard",
      decidedBy: "agent_setting",
      agentLevel: agent?.securityLevel ?? null,
      installedStandard: true,
      installedHighest: false,
    })
    // The open plan of a session refused a seat before is still its plan.
    .onConflictDoNothing();
  const given = await store.giveWarm({
    ...SPEC,
    launchPlan: INSTALLED,
    now: new Date(),
    queue: TEST_QUEUE,
    sessionId: session.id,
    ...(leaveVolume ? { leaveVolume } : {}),
  });
  return {
    given,
    executionId: boot.executionId,
    claim: () =>
      gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: boot.executionId,
          execution_generation: boot.generation,
          credential: { kind: "launch_nonce", nonce },
          capabilities: CARRIES,
        },
      ),
  };
}

/** The session's next turn runs in a warm seat; its checkpoint is optional. */
async function ranInWarmSeat(
  session: Session,
  { saved = true, leaveVolume = false } = {},
) {
  await send(session);
  const seat = await giveWarm(session, leaveVolume);
  expect(seat.given?.warm).toBe(true);
  const worker = workerOf(await seat.claim(), seat.executionId);
  const turn = await deliverTurn(gateway, worker);
  await finishTurn(gateway, worker, turn, saved);
  await gone(seat.executionId);
}

/** A claim by an ordinary launch, on the session's own volume. */
async function claimedOnItsOwnVolume(
  session: Session,
  capabilities: { workspace_restore?: true; workspace_stale?: true } = CARRIES,
) {
  const { executionId, generation, nonce } = await launchSession(db, {
    sessionId: session.id,
  });
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: executionId,
      execution_generation: generation,
      credential: { kind: "launch_nonce", nonce },
      capabilities,
    },
  );
  return { claim, worker: workerOf(claim, executionId) };
}

/** What a claim tells its worker of the workspace. */
const told = (claim: {
  restore: { revision: number } | null;
  workspace_restore?: { revision: number } | undefined;
  workspace_stale?: true | undefined;
  workspace_damaged?: true | undefined;
}) => ({
  restore: claim.restore?.revision ?? null,
  workspace: claim.workspace_restore?.revision ?? null,
  stale: claim.workspace_stale === true,
  ...(claim.workspace_damaged === undefined ? {} : { damaged: true }),
});

const DAMAGED = restoreRefusedReason(
  "CHECKPOINT_DAMAGED",
  "workspace.bundle is missing",
);
const REFUSED = restoreRefusedReason(
  "CHECKPOINT_UNAVAILABLE",
  "manifest names 9 objects, over the 3-object limit",
);
const STORE_DOWN = "connect ECONNREFUSED";
/** Its container went away before it said anything. */
const GONE = null;

/** The session's next workers end before they ask for input, each its way. */
async function startupsEnd(session: Session, ends: readonly (string | null)[]) {
  for (const reason of ends) {
    const { worker } = await claimedOnItsOwnVolume(session);
    if (reason !== null) {
      await gateway.release(worker.principal, { ...worker.scope, reason });
    }
    await gone(worker.executionId);
    await db
      .update(sessions)
      .set({ restoreRetryAt: null })
      .where(eq(sessions.id, session.id));
  }
  return (await rowOf(session)).admissionState;
}

const restart = (session: Session, key = "first", discard = false) =>
  createPostgresSessionStops(db).cancelQueued({
    principal: { ownerId: session.ownerId },
    sessionId: session.id,
    idempotencyKey: `restart:${key}`,
    restart: true,
    ...(discard ? { discardUnsaved: true as const } : {}),
  });

/**
 * An operator goes on without the conversation of a session that stopped, and
 * a message follows: input no worker took is not run again.
 */
async function startFresh(
  session: Session,
  stopped: Partial<typeof sessions.$inferInsert> = {},
) {
  await db
    .update(sessions)
    .set({ admissionState: "recovery_required", status: "failed", ...stopped })
    .where(eq(sessions.id, session.id));
  const decided = await createPostgresSessionControl(db).decideRecoveryAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.id,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    decision: {
      decision: "start_fresh",
      expected_revision: (await rowOf(session)).revision,
      reason: "goes on without its conversation",
    },
    now: new Date(),
  });
  expect(decided.outcome).toBe("accepted");
  await send(session);
}

const startedOver = (session: Session) =>
  db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.sessionId, session.id),
        sql`${events.payload}->>'subtype' = ${WORKSPACE_STARTED_OVER_SUBTYPE}`,
      ),
    )
    .orderBy(asc(events.id));

const polls = (worker: TestWorker) =>
  gateway.nextInput(worker.principal, worker.scope);

describe("a session whose last worker ran in a warm seat", () => {
  test.each([
    ["given to it as any", false],
    ["given over its sealed volume", true],
  ])(
    "restarted, writes the last checkpoint over its own volume: %s",
    async (_, leaveVolume) => {
      const session = await ranOnItsOwnVolume();
      await ranInWarmSeat(session, { leaveVolume });
      await restart(session);
      await send(session);

      const { claim } = await claimedOnItsOwnVolume(session);

      expect(told(claim)).toEqual({ restore: null, workspace: 1, stale: true });
    },
  );

  test("is told so at each claim until a worker started on its own volume, whose files are then kept until the next checkpoint", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await restart(session);
    await send(session);

    // Gone before it asked for input: it may have written nothing over.
    const first = await claimedOnItsOwnVolume(session);
    await gone(first.worker.executionId);
    await db
      .update(sessions)
      .set({ restoreRetryAt: null })
      .where(eq(sessions.id, session.id));
    const second = await claimedOnItsOwnVolume(session);
    expect(told(second.claim)).toEqual({
      restore: null,
      workspace: 1,
      stale: true,
    });

    // Started, and gone before it saved anything of the new context.
    const turn = await deliverTurn(gateway, second.worker);
    await finishTurn(gateway, second.worker, turn, false);
    await restart(session, "again");
    await gone(second.worker.executionId);
    await send(session);
    const third = await claimedOnItsOwnVolume(session);
    expect(told(third.claim)).toEqual({
      restore: null,
      workspace: 1,
      stale: false,
    });
    expect(await startedOver(session)).toEqual([]);
  });

  test("is not handed, without its conversation, to a worker that would keep the old files", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await restart(session);
    await send(session);

    await expect(
      claimedOnItsOwnVolume(session, { workspace_restore: true }),
    ).rejects.toMatchObject({ status: 503 });
    expect(await rowOf(session)).toMatchObject({ restoreAttemptId: null });
  });

  test("goes on from its checkpoint as before on a worker that knows no stale volume: a restore replaces it", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await send(session);

    const { claim } = await claimedOnItsOwnVolume(session, {});

    expect(claim.restore?.revision).toBe(1);
  });

  test("is not stale any more after an attempt a control-host opened that knows no mark", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    const { workspaceAwayAttemptId } = await rowOf(session);
    expect(workspaceAwayAttemptId).not.toBeNull();
    await send(session);
    const between = await claimedOnItsOwnVolume(session);
    const turn = await deliverTurn(gateway, between.worker);
    await finishTurn(gateway, between.worker, turn);
    await gone(between.worker.executionId);
    // As that control-host leaves the row: the mark it does not know.
    await db
      .update(sessions)
      .set({ workspaceAwayAttemptId })
      .where(eq(sessions.id, session.id));
    await restart(session);
    await send(session);

    const { claim } = await claimedOnItsOwnVolume(session);

    expect(told(claim)).toEqual({ restore: null, workspace: 2, stale: false });
  });
});

describe("a session that moves between its own volume and the one for Docker", () => {
  /** A claim by a launch with Docker, which runs on a volume of its own. */
  async function claimedWithDocker(
    session: Session,
    capabilities: Parameters<typeof claimedOnItsOwnVolume>[1] = CARRIES,
  ) {
    const launch = await launchSession(db, { sessionId: session.id });
    const [plan] = await db
      .insert(launchPlans)
      .values({
        sessionId: session.id,
        workerLaunchId: launch.executionId,
        outcome: "launch",
        level: "highest",
        runtime: "highest",
        decidedBy: "installation",
        installedStandard: true,
        installedHighest: true,
        installedDocker: true,
        dockerRequested: true,
        dockerPolicy: "repository",
        docker: true,
      })
      .returning({ id: launchPlans.id });
    await db
      .update(workerLaunches)
      .set({ planId: plan?.id ?? null })
      .where(eq(workerLaunches.executionId, launch.executionId));
    const claim = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
        capabilities,
      },
    );
    return { claim, worker: workerOf(claim, launch.executionId) };
  }
  type Claims = typeof claimedOnItsOwnVolume;

  /**
   * A turn that leaves no checkpoint, and an operator who goes on without it:
   * what the next claim is told is about the volumes alone.
   */
  async function ran(claims: Claims, session: Session) {
    const { claim, worker } = await claims(session);
    const turn = await deliverTurn(gateway, worker);
    await finishTurn(gateway, worker, turn, false);
    await gone(worker.executionId);
    await startFresh(session);
    return told(claim);
  }
  /** A claim whose worker goes before it asks for input. */
  async function neverStarted(claims: Claims, session: Session) {
    const { claim, worker } = await claims(session);
    await gone(worker.executionId);
    await db
      .update(sessions)
      .set({ restoreRetryAt: null })
      .where(eq(sessions.id, session.id));
    return told(claim);
  }
  /** A session whose one turn ran on its own volume and was not saved. */
  async function neverSaved(): Promise<Session> {
    const ownerId = crypto.randomUUID();
    const worker = await claimedSession(db, gateway, { ownerId });
    const turn = await deliverTurn(gateway, worker);
    await finishTurn(gateway, worker, turn, false);
    await gone(worker.executionId);
    const session = { id: worker.sessionId, ownerId };
    await startFresh(session);
    return session;
  }
  const FRESH = { restore: null, workspace: null, stale: false };
  const BEHIND = { ...FRESH, stale: true };

  test("keeps nothing of the one it comes to, and says it started over, where no checkpoint is there to write over it", async () => {
    const session = await neverSaved();

    expect(await ran(claimedWithDocker, session)).toEqual(BEHIND);
    expect(await startedOver(session)).toHaveLength(1);
    expect(await ran(claimedOnItsOwnVolume, session)).toEqual(BEHIND);
    expect(await startedOver(session)).toHaveLength(2);
  });

  test("goes on from the one it last ran on, until a worker started on the other", async () => {
    const session = await neverSaved();

    expect(await ran(claimedOnItsOwnVolume, session)).toEqual(FRESH);
    await ran(claimedWithDocker, session);
    expect(await ran(claimedWithDocker, session)).toEqual(FRESH);
    expect(await neverStarted(claimedOnItsOwnVolume, session)).toEqual(BEHIND);
    expect(await neverStarted(claimedWithDocker, session)).toEqual(FRESH);
    expect(await ran(claimedOnItsOwnVolume, session)).toEqual(BEHIND);
    expect(await ran(claimedOnItsOwnVolume, session)).toEqual(FRESH);
    expect(await startedOver(session)).toHaveLength(2);
  });

  test("with Docker from its first launch, has nothing behind it to clear", async () => {
    const ownerId = crypto.randomUUID();
    const session = { id: await firstInput(db, { ownerId }), ownerId };

    expect(await neverStarted(claimedWithDocker, session)).toEqual(FRESH);
    expect(await neverStarted(claimedWithDocker, session)).toEqual(FRESH);
  });

  test("restarted, writes the last checkpoint over the volume it comes to", async () => {
    const session = await ranOnItsOwnVolume();
    await send(session);
    const docker = await claimedWithDocker(session);
    const turn = await deliverTurn(gateway, docker.worker);
    await finishTurn(gateway, docker.worker, turn);
    await gone(docker.worker.executionId);
    await restart(session);
    await send(session);

    const { claim } = await claimedOnItsOwnVolume(session);

    expect(told(claim)).toEqual({ restore: null, workspace: 1, stale: true });
  });

  test("restarted with unsaved work given up, comes to a volume that is behind, saved since or not", async () => {
    for (const savedSince of [false, true]) {
      const session = await ranOnItsOwnVolume();
      await send(session);
      const { worker } = await claimedWithDocker(session);
      await finishTurn(
        gateway,
        worker,
        await deliverTurn(gateway, worker),
        false,
      );
      const held = (checkpointPendingReason: "workspace_too_large" | null) =>
        db
          .update(sessions)
          .set({ checkpointPendingReason })
          .where(eq(sessions.id, session.id));
      await held("workspace_too_large");
      expect(await restart(session, "first", true)).toMatchObject({
        unsaved: "lost",
      });
      if (savedSince) await held(null);
      await send(session);
      await gone(worker.executionId);

      const { claim } = await claimedOnItsOwnVolume(session);

      expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: true });
    }
  });

  test("is not handed, with nothing to restore, to a worker that would keep the old files", async () => {
    const session = await neverSaved();

    await expect(
      claimedWithDocker(session, { workspace_restore: true }),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe("a session whose work could not be saved, restarted", () => {
  /** Its last turn ran on its own volume, and the save after it failed. */
  async function notSaved(
    session: Session,
    held: Partial<typeof sessions.$inferInsert>,
  ) {
    await send(session);
    const { worker } = await claimedOnItsOwnVolume(session);
    const turn = await deliverTurn(gateway, worker);
    await finishTurn(gateway, worker, turn, false);
    await db
      .update(sessions)
      .set({ checkpointPendingReason: null, ...held })
      .where(eq(sessions.id, session.id));
    return worker;
  }
  /**
   * Started over while `worker` is still there, which goes for the next, by
   * someone told that unsaved work goes unless `discard` is false.
   */
  const again = async (
    session: Session,
    worker: TestWorker,
    { key = "first", discard = true } = {},
  ) => {
    await restart(session, key, discard);
    await send(session);
    await gone(worker.executionId);
    return claimedOnItsOwnVolume(session);
  };
  /** A session that never had a save, its first turn over. */
  const neverSaved = async () => {
    const ownerId = crypto.randomUUID();
    const worker = await claimedSession(db, gateway, { ownerId });
    const turn = await deliverTurn(gateway, worker);
    await finishTurn(gateway, worker, turn, false);
    const session = { id: worker.sessionId, ownerId };
    await db
      .update(sessions)
      .set({ checkpointPendingReason: "workspace_too_large" })
      .where(eq(sessions.id, session.id));
    return { session, worker };
  };
  const UNSAVED = [
    ["is too large", { checkpointPendingReason: "workspace_too_large" }],
    [
      "holds what a save cannot",
      {
        checkpointPendingReason: "publish_failed",
        checkpointPendingCause: { kind: "nested_repository", path: null },
      },
    ],
    ["was left by a worker that went without it", { unsavedTurnSequence: 2 }],
  ] as const;

  test.each(UNSAVED)(
    "goes on from the folder that %s where nobody was told that it goes, and says that it is kept",
    async (_, held) => {
      const session = await ranOnItsOwnVolume();
      const worker = await notSaved(session, held);

      expect(await restart(session)).toMatchObject({ unsaved: "kept" });
      expect(await restart(session)).toMatchObject({ unsaved: "kept" });
      const { claim } = await again(session, worker, { discard: false });

      expect(told(claim)).toEqual({
        restore: null,
        workspace: 0,
        stale: false,
      });
    },
  );

  test("gives the folder up once somebody was told, however they started over before", async () => {
    const session = await ranOnItsOwnVolume();
    const worker = await notSaved(session, UNSAVED[0][1]);
    expect(await restart(session, "untold")).toMatchObject({ unsaved: "kept" });
    expect(await restart(session, "told", true)).toMatchObject({
      unsaved: "lost",
    });
    const { claim } = await again(session, worker, { discard: false });
    expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: true });
  });

  test("keeps the folder once it is saved after it was given up", async () => {
    const session = await ranOnItsOwnVolume();
    const worker = await notSaved(session, UNSAVED[0][1]);
    await restart(session, "first", true);
    await db
      .update(sessions)
      .set({ checkpointPendingReason: null })
      .where(eq(sessions.id, session.id));
    await send(session);
    await gone(worker.executionId);
    const { claim } = await claimedOnItsOwnVolume(session);
    expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: false });
  });

  test("keeps the folder that was not known to be unsaved when somebody started over", async () => {
    const session = await ranOnItsOwnVolume();
    const worker = await notSaved(session, {});
    const started = await restart(session, "first", true);
    expect(started).not.toHaveProperty("unsaved");
    await send(session);
    // The save its worker made as it went failed.
    await db
      .update(sessions)
      .set({ checkpointPendingReason: "workspace_too_large" })
      .where(eq(sessions.id, session.id));
    await gone(worker.executionId);
    const { claim } = await claimedOnItsOwnVolume(session);
    expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: false });
  });

  test("says that work goes with a volume that goes with its worker", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await db
      .update(sessions)
      .set({ checkpointPendingReason: "workspace_too_large" })
      .where(eq(sessions.id, session.id));
    expect(await restart(session)).toMatchObject({ unsaved: "lost" });
  });

  test.each([
    ["the objects of the last checkpoint are gone", true],
    ["nothing was ever saved", false],
  ])("keeps the folder where %s, told or not", async (_, saved) => {
    let session: Session;
    let worker: TestWorker;
    if (saved) {
      session = await ranOnItsOwnVolume();
      worker = await notSaved(session, UNSAVED[0][1]);
      await db
        .update(schema.checkpoints)
        .set({ collectedAt: new Date() })
        .where(eq(schema.checkpoints.sessionId, session.id));
    } else {
      ({ session, worker } = await neverSaved());
    }
    expect(await restart(session, "told", true)).toMatchObject({
      unsaved: "kept",
    });

    const next = await again(session, worker);

    expect(told(next.claim).stale).toBe(false);
    await polls(next.worker);
    expect(await startedOver(session)).toEqual([]);
  });

  test("keeps the folder once each worker found the checkpoint damaged that was to be written over it", async () => {
    const session = await ranOnItsOwnVolume();
    const worker = await notSaved(session, UNSAVED[0][1]);
    await restart(session, "first", true);
    await send(session);
    await gone(worker.executionId);
    expect(await startupsEnd(session, [DAMAGED, DAMAGED, DAMAGED])).toBe(
      "recovery_required",
    );
    await startFresh(session);

    const next = await claimedOnItsOwnVolume(session);

    expect(told(next.claim)).toEqual({
      restore: null,
      workspace: null,
      stale: false,
    });
    await polls(next.worker);
    expect(await startedOver(session)).toEqual([]);
  });

  test("keeps the folder where an operator goes on in place of the restart", async () => {
    const session = await ranOnItsOwnVolume();
    const worker = await notSaved(session, UNSAVED[0][1]);
    await restart(session, "first", true);
    await gone(worker.executionId);
    await startFresh(session);
    const { claim } = await claimedOnItsOwnVolume(session);
    expect(told(claim)).toEqual({
      restore: null,
      workspace: null,
      stale: false,
    });
  });

  test.each(UNSAVED)(
    "starts from the last checkpoint, not the folder that %s, until a worker started",
    async (_, held) => {
      const session = await ranOnItsOwnVolume();
      const worker = await notSaved(session, held);
      // Nothing gives the folder up before a person chose to.
      expect((await rowOf(session)).workspaceAwayAttemptId).toBeNull();

      const first = await again(session, worker);
      expect(told(first.claim)).toEqual({
        restore: null,
        workspace: 0,
        stale: true,
      });
      // Gone before it asked for input: the next is told so again.
      await gone(first.worker.executionId);
      await db
        .update(sessions)
        .set({ restoreRetryAt: null })
        .where(eq(sessions.id, session.id));
      const second = await claimedOnItsOwnVolume(session);
      expect(told(second.claim)).toMatchObject({ workspace: 0, stale: true });

      // Its turn is saved, and the session goes on from there.
      await finalizeTurn(
        gateway,
        second.worker,
        await deliverTurn(gateway, second.worker),
        1,
      );
      await gone(second.worker.executionId);
      await send(session);
      const third = await claimedOnItsOwnVolume(session);
      expect(told(third.claim)).toEqual({
        restore: 1,
        workspace: null,
        stale: false,
      });
      expect(await startedOver(session)).toEqual([]);
    },
  );

  test.each([
    ["nothing kept from being saved", null],
    [
      "only its conversation kept from being saved",
      "transcript_too_large" as const,
    ],
  ])("keeps the folder %s", async (_, checkpointPendingReason) => {
    const session = await ranOnItsOwnVolume();
    const worker = await notSaved(session, {});

    await restart(session);
    await send(session);
    // Set last: no message is taken for a conversation that is full.
    await db
      .update(sessions)
      .set({ checkpointPendingReason })
      .where(eq(sessions.id, session.id));
    await gone(worker.executionId);
    const { claim } = await claimedOnItsOwnVolume(session);

    expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: false });
  });

  test("keeps the folder of the new context at a restart after it", async () => {
    const session = await ranOnItsOwnVolume();
    const left = await notSaved(session, { unsavedTurnSequence: 2 });
    const { worker } = await again(session, left);
    const turn = await deliverTurn(gateway, worker);
    await finishTurn(gateway, worker, turn, false);

    const { claim } = await again(session, worker, { key: "second" });

    expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: false });
  });
});

describe("a worker that started", () => {
  const ready = (worker: TestWorker) =>
    gateway.ready(worker.principal, { ...worker.scope, restored_revision: 1 });

  test.each([
    ["asks for input", [polls, polls]],
    ["says it restored, then asks for input", [ready, ready, polls]],
  ])(
    "settles the failures before it, the count of starts and the volume together, once: %s",
    async (_, reports) => {
      const session = await ranOnItsOwnVolume();
      await ranInWarmSeat(session);
      await send(session);
      const { worker } = await claimedOnItsOwnVolume(session);
      await db
        .update(sessions)
        .set({ restoreFailureCount: 1, restoreFailureReason: STORE_DOWN })
        .where(eq(sessions.id, session.id));
      const before = await rowOf(session);
      expect(before.workspaceAwayAttemptId).toBe(worker.scope.attempt_id);

      for (const report of reports) {
        await report(worker);
        expect(await rowOf(session)).toMatchObject({
          restoreAttemptId: null,
          restoreFailureCount: 0,
          restoreFailureReason: null,
          restoreSuccessCount: before.restoreSuccessCount + 1,
          workspaceAwayAttemptId: null,
        });
      }
    },
  );
});

describe("start_fresh", () => {
  test.each([
    ["every worker went away", [GONE, GONE, GONE]],
    ["the store was down", [STORE_DOWN, STORE_DOWN, STORE_DOWN]],
    ["a setting refused it", [REFUSED, REFUSED, REFUSED]],
    [
      "the conversation could not be read",
      [restoreRefusedReason("INCOMPATIBLE_CHECKPOINT", "sdkVersion")],
    ],
    [
      "the engine lacks a feature",
      [unsupportedFeaturesReason({ kind: "claude", version: "1" }, ["mcp"])],
    ],
    // Of a restore with its conversation: the workspace alone is not tried yet.
    ["the whole of it was damaged", [DAMAGED, DAMAGED, DAMAGED]],
  ])(
    "writes the last checkpoint over a volume behind it, where %s",
    async (_, ends) => {
      const session = await ranOnItsOwnVolume();
      await ranInWarmSeat(session);
      await send(session);
      expect(await startupsEnd(session, ends)).toBe("recovery_required");
      await startFresh(session);

      const { claim } = await claimedOnItsOwnVolume(session);

      expect(told(claim)).toEqual({ restore: null, workspace: 1, stale: true });
    },
  );

  test("writes the last checkpoint over a volume behind it, where the runtime was retired before a launch", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await startFresh(session, {
      restoreFailureCount: 1,
      restoreFailureReason: RUNTIME_RETIRED_REASON,
    });
    await send(session);

    const { claim } = await claimedOnItsOwnVolume(session);

    expect(told(claim)).toEqual({ restore: null, workspace: 1, stale: true });
  });

  // Restarted, so that the workspace is what is being brought back, alone.
  test.each([
    ["every worker went away", [GONE, GONE, GONE]],
    ["the store was down", [STORE_DOWN, STORE_DOWN, STORE_DOWN]],
    ["a setting refused it", [REFUSED, REFUSED, REFUSED]],
    ["the last worker went away", [DAMAGED, DAMAGED, GONE]],
    ["one between them went away", [DAMAGED, GONE, DAMAGED]],
    ["the first of them went away", [GONE, DAMAGED, DAMAGED]],
  ])(
    "after a restart, names that checkpoint again, where %s",
    async (_, ends) => {
      const session = await ranOnItsOwnVolume();
      await ranInWarmSeat(session);
      await restart(session);
      await send(session);
      expect(await startupsEnd(session, ends)).toBe("recovery_required");
      await startFresh(session);

      const { claim } = await claimedOnItsOwnVolume(session);

      expect(told(claim)).toEqual({ restore: null, workspace: 1, stale: true });
    },
  );

  test("after a restart, names that checkpoint again where the session stopped for something else after fewer damaged starts than stop it", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await restart(session);
    await send(session);
    // The third was counted before the count started over.
    await startupsEnd(session, [DAMAGED, DAMAGED, DAMAGED]);
    await startFresh(session, { restoreFailureCount: 2 });

    const { claim } = await claimedOnItsOwnVolume(session);

    expect(told(claim)).toEqual({ restore: null, workspace: 1, stale: true });
  });

  test("leaves a checkpoint each of the last workers found damaged, and says that it is damaged, not that there is none", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await send(session);
    const damaged = [DAMAGED, DAMAGED, DAMAGED];
    await startupsEnd(session, damaged);
    await startFresh(session);
    expect(await startupsEnd(session, damaged)).toBe("recovery_required");
    await startFresh(session);

    const { claim, worker } = await claimedOnItsOwnVolume(session);
    expect(told(claim)).toEqual({
      restore: null,
      workspace: null,
      stale: true,
      damaged: true,
    });

    await polls(worker);
    expect(await startedOver(session)).toEqual([
      {
        payload: {
          type: "system",
          subtype: WORKSPACE_STARTED_OVER_SUBTYPE,
          attempt_id: claim.attempt_id,
          checkpoint_damaged: true,
        },
      },
    ]);
  });

  test("leaves the session's own volume as it is where the last worker ran on it", async () => {
    const session = await ranOnItsOwnVolume();
    await startFresh(session);
    await send(session);

    const { claim } = await claimedOnItsOwnVolume(session);

    expect(told(claim)).toEqual({
      restore: null,
      workspace: null,
      stale: false,
    });
  });

  test("starts a new workspace and says so once, not on the old files, where its checkpoints were lost", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await forgetLostCheckpoints(db, new Date());
    await startFresh(session);
    await send(session);

    const { claim, worker } = await claimedOnItsOwnVolume(session);
    expect(told(claim)).toEqual({
      restore: null,
      workspace: null,
      stale: true,
    });
    expect(await startedOver(session)).toEqual([]);

    await polls(worker);
    await polls(worker);
    expect(await startedOver(session)).toEqual([
      {
        payload: {
          type: "system",
          subtype: WORKSPACE_STARTED_OVER_SUBTYPE,
          attempt_id: claim.attempt_id,
        },
      },
    ]);
    expect(await rowOf(session)).toMatchObject({
      workspaceAwayAttemptId: null,
    });
  });

  test("then a restart names no checkpoint whose objects are gone", async () => {
    const session = await ranOnItsOwnVolume();
    await ranInWarmSeat(session);
    await forgetLostCheckpoints(db, new Date());
    await startFresh(session);
    await restart(session);
    await send(session);

    const { claim } = await claimedOnItsOwnVolume(session);

    expect(told(claim)).toEqual({
      restore: null,
      workspace: null,
      stale: true,
    });
  });
});

describe("a restart keeps the session's own volume, so no warm seat is given", () => {
  test("once it is asked for, nor until the new context has a checkpoint", async () => {
    const session = await ranOnItsOwnVolume();
    await restart(session);
    await send(session);
    expect((await giveWarm(session)).given).toBeNull();

    const { claim, worker } = await claimedOnItsOwnVolume(session);
    expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: false });
    await gone(worker.executionId);
    expect(await rowOf(session)).toMatchObject({
      contextRestartRequestedAt: null,
      workspaceRestoreRevision: 0,
    });
    // With a restore point too, so that the missing one is not the reason.
    await db
      .update(sessions)
      .set({ contextResetCheckpointRevision: null, restoreRetryAt: null })
      .where(eq(sessions.id, session.id));
    expect((await giveWarm(session)).given).toBeNull();
  });

  test("asked for after one was given: its worker gets no session, goes, and the next launch is on the volume", async () => {
    const session = await ranOnItsOwnVolume();
    await send(session);
    const seat = await giveWarm(session);
    expect(seat.given?.warm).toBe(true);
    await restart(session);
    await send(session);

    await expect(seat.claim()).rejects.toThrow("No session is waiting");
    const [execution] = await db
      .select({ desiredState: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, seat.executionId));
    expect(execution?.desiredState).toBe("terminated");
    await gone(seat.executionId);

    const { claim } = await claimedOnItsOwnVolume(session);
    expect(told(claim)).toEqual({ restore: null, workspace: 0, stale: false });
  });
});
