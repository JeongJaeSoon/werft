import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { WORKSPACE_STARTED_OVER_SUBTYPE } from "@werft-ai/contracts";
import { WARM_BOOT_GENERATION, type WorkerGateway } from "@werft-ai/platform";
import { unsupportedFeaturesReason } from "@werft-ai/runtime-core";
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
} from "../schema.ts";
import {
  deliverTurn,
  finishTurn,
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { launchSession, TEST_QUEUE } from "../testing/launches.ts";
import {
  claimedSession,
  moveToPartition,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import {
  INCOMPATIBLE_CHECKPOINT_REASON,
  RUNTIME_RETIRED_REASON,
} from "./restore-failures.ts";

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
}) => ({
  restore: claim.restore?.revision ?? null,
  workspace: claim.workspace_restore?.revision ?? null,
  stale: claim.workspace_stale === true,
});

const restart = (session: Session, key = "first") =>
  createPostgresSessionStops(db).cancelQueued({
    principal: { ownerId: session.ownerId },
    sessionId: session.id,
    idempotencyKey: `restart:${key}`,
    restart: true,
  });

/** An operator goes on without the conversation of a session that stopped. */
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

describe("start_fresh", () => {
  test.each([
    ["the conversation could not be read", INCOMPATIBLE_CHECKPOINT_REASON],
    ["the runtime was retired", RUNTIME_RETIRED_REASON],
    [
      "the engine lacks a feature",
      unsupportedFeaturesReason({ kind: "claude", version: "1" }, []),
    ],
  ])(
    "brings back the last checkpoint's workspace over a volume behind it, where %s",
    async (_, restoreFailureReason) => {
      const session = await ranOnItsOwnVolume();
      await ranInWarmSeat(session);
      await startFresh(session, {
        restoreFailureCount: 1,
        restoreFailureReason,
      });
      await send(session);

      const { claim } = await claimedOnItsOwnVolume(session);

      expect(told(claim)).toEqual({ restore: null, workspace: 1, stale: true });
    },
  );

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

  test.each([
    [
      "its checkpoints were lost",
      async () => {
        await forgetLostCheckpoints(db, new Date());
      },
      {},
    ],
    [
      "the workspace itself could not be restored",
      async () => {},
      { restoreFailureCount: 3, restoreFailureReason: "bundle_damaged" },
    ],
    [
      "nothing was ever saved but a workspace already being brought back alone, which failed",
      async () => {},
      {
        restoreFailureCount: 3,
        restoreFailureReason: INCOMPATIBLE_CHECKPOINT_REASON,
        workspaceRestoreRevision: 1,
      },
    ],
  ])(
    "starts a new workspace and says so once, not on the old files, where %s",
    async (_, lose, stopped) => {
      const session = await ranOnItsOwnVolume();
      await ranInWarmSeat(session);
      await lose();
      await startFresh(session, stopped);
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
    },
  );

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
