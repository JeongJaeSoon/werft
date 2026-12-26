import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresSessionControl,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  type SessionStopParticipation,
  stopJoiningSession,
} from "./emergency-stop.ts";
import { revokeExecutionAtomic } from "./execution-revocation.ts";
import { sealWorkspaceStamp } from "./workspace-stamp.ts";

const CATALOG = testSessionCatalog({
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const STAMP = {
  nonce: "n",
  revision: 0,
  manifestSha256: "a".repeat(64),
  fingerprint: "f",
  image: "sha256:worker",
  sessionRevision: 0,
  attemptId: "att",
};
const SEAL = {
  revision: 0,
  manifestSha256: "a".repeat(64),
  fingerprint: "f",
};

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
  await db
    .insert(schema.installationConfig)
    .values({ key: "workspace_reuse", value: true });
});

const switchOff = () =>
  db
    .update(schema.installationConfig)
    .set({ value: false })
    .where(eq(schema.installationConfig.key, "workspace_reuse"));

afterEach(async () => {
  await client.close();
});

const claimed = () =>
  claimedSession(db, gateway, { ownerId: crypto.randomUUID() });

function fenceOf(worker: Awaited<ReturnType<typeof claimed>>) {
  const { kind: _kind, ...fence } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
  return fence;
}

async function commit(worker: Awaited<ReturnType<typeof claimed>>) {
  const fence = fenceOf(worker);
  const committed = await commitCheckpoint(db, {
    checkpoint: {
      revision: 0,
      manifest_ref: `s3://bucket/${worker.sessionId}/0.json`,
      manifest_sha256: "a".repeat(64),
    },
    fence,
    now: new Date(),
    sessionId: worker.sessionId,
    turnId: null,
  });
  expect(committed.outcome).toBe("committed");
}

async function row(id: string) {
  const [found] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (!found) throw new Error("session vanished");
  return found;
}

async function stamped(
  id: string,
  also: Partial<typeof sessions.$inferInsert> = {},
) {
  await db
    .update(sessions)
    .set({ workspaceStamp: STAMP, ...also })
    .where(eq(sessions.id, id));
}

describe("a workspace stamp is sealed", () => {
  test("for the checkpoint the pointer names, while the attempt holds the session", async () => {
    const worker = await claimed();
    await commit(worker);

    const nonce = await sealWorkspaceStamp(db, fenceOf(worker), SEAL);

    expect(nonce).toHaveLength(64);
    expect((await row(worker.sessionId)).workspaceStamp).toEqual({
      ...STAMP,
      nonce: nonce as string,
      sessionRevision: (await row(worker.sessionId)).revision,
      attemptId: fenceOf(worker).attemptId,
    });
  });

  test.each([
    ["another revision", { ...SEAL, revision: 1 }],
    ["another manifest", { ...SEAL, manifestSha256: "b".repeat(64) }],
  ])("not for %s", async (_name, request) => {
    const worker = await claimed();
    await commit(worker);

    expect(await sealWorkspaceStamp(db, fenceOf(worker), request)).toBeNull();
    expect((await row(worker.sessionId)).workspaceStamp).toBeNull();
  });

  test("not while the installation has reuse off", async () => {
    const worker = await claimed();
    await commit(worker);
    await switchOff();

    expect(await sealWorkspaceStamp(db, fenceOf(worker), SEAL)).toBeNull();
  });

  test("not past the lease", async () => {
    const worker = await claimed();
    await commit(worker);
    const fence = fenceOf(worker);

    expect(
      await sealWorkspaceStamp(
        db,
        { ...fence, leaseEpoch: fence.leaseEpoch - 1 },
        SEAL,
      ),
    ).toBeNull();
  });

  test("not with a turn under way", async () => {
    const worker = await claimed();
    await commit(worker);
    await gateway.nextInput(worker.principal, worker.scope);

    expect(await sealWorkspaceStamp(db, fenceOf(worker), SEAL)).toBeNull();
  });

  test.each([
    [["member"], true],
    [["guest"], false],
    [["external"], false],
    [[undefined], false],
    [["member", "member"], true],
    [["guest", "member"], false],
    [["member", "guest"], false],
    [["member", "guest", "member"], false],
  ])(
    "by who asked for every turn the attempt ran: %j",
    async (kinds, seals) => {
      const authOf = (kind: string | undefined) => ({
        method: "slack_link" as const,
        installation_id: crypto.randomUUID(),
        linked_account_id: crypto.randomUUID(),
        linked_account_revision: 0,
        slack_user_kind: kind,
      });
      const worker = await claimed();
      await commit(worker);
      await gateway.nextInput(worker.principal, worker.scope);
      const [first, ...later] = kinds;
      await client.query(
        "UPDATE turns SET status = 'completed', requester_auth = $1::jsonb WHERE session_id = $2",
        [JSON.stringify(authOf(first)), worker.sessionId],
      );
      for (const [index, kind] of later.entries()) {
        await client.query(
          `INSERT INTO turns (session_id, sequence, message, status, attempt_id,
           requester_kind, requester_id, requester_auth)
         VALUES ($1, $2, 'go on', 'completed', $3, 'user', $4, $5::jsonb)`,
          [
            worker.sessionId,
            index + 2,
            fenceOf(worker).attemptId,
            crypto.randomUUID(),
            JSON.stringify(authOf(kind)),
          ],
        );
      }

      const nonce = await sealWorkspaceStamp(db, fenceOf(worker), SEAL);

      expect(nonce !== null).toBe(seals);
    },
  );

  test("not by a worker started ahead of the session, whose volume goes with its Pod", async () => {
    const worker = await claimed();
    await commit(worker);
    await db
      .update(schema.workerLaunches)
      .set({ warm: true })
      .where(eq(schema.workerLaunches.executionId, worker.executionId));

    expect(await sealWorkspaceStamp(db, fenceOf(worker), SEAL)).toBeNull();
  });

  test("not for a session launched with Docker", async () => {
    const worker = await claimed();
    await commit(worker);
    const [plan] = await db
      .insert(schema.launchPlans)
      .values({
        sessionId: worker.sessionId,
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
      .returning({ id: schema.launchPlans.id });
    await db
      .update(schema.workerLaunches)
      .set({ planId: (plan as { id: string }).id })
      .where(eq(schema.workerLaunches.executionId, worker.executionId));

    expect(await sealWorkspaceStamp(db, fenceOf(worker), SEAL)).toBeNull();
  });
});

/**
 * The claim after a worker that left a checkpoint and `stamp` behind, with a
 * new input waiting.
 */
async function nextClaim(
  // Over a seal of the session as it stands.
  over: Partial<typeof STAMP>,
  capabilities?: { workspace_reuse: true },
  before: (sessionId: string) => Promise<unknown> = async () => {},
) {
  const worker = await claimed();
  const { sessionId } = worker;
  await commit(worker);
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
  const stamp = {
    ...STAMP,
    sessionRevision: (await row(sessionId)).revision,
    attemptId: fenceOf(worker).attemptId,
    ...over,
  };
  await db
    .update(sessions)
    .set({
      workspaceStamp: stamp,
      admissionState: "active",
      status: "idle",
      restoreRetryAt: null,
    })
    .where(eq(sessions.id, sessionId));
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: { ownerId: (await row(sessionId)).ownerId as string },
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message: "next",
    limits: { storageLimitBytes: 1e15 },
  });
  expect(appended.outcome).toBe("accepted");
  expect((await row(sessionId)).workspaceStamp).toEqual(stamp);
  const next = await launchSession(db, { sessionId });
  await before(sessionId);
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      ...(capabilities === undefined ? {} : { capabilities }),
      execution_id: next.executionId,
      execution_generation: next.generation,
      credential: { kind: "launch_nonce", nonce: next.nonce },
    },
  );
  return { sessionId, claim };
}

describe("a claim is handed the seal", () => {
  const asking = { workspace_reuse: true as const };

  test("of the checkpoint it restores, once", async () => {
    const { sessionId, claim } = await nextClaim({}, asking);

    expect(claim.workspace_reuse).toEqual({ nonce: "n", fingerprint: "f" });
    expect((await row(sessionId)).workspaceStamp).toBeNull();
  });

  test("not one sealed before the installation switched reuse off", async () => {
    const { claim } = await nextClaim({}, asking, switchOff);

    expect(claim.restore).not.toBeNull();
    expect(claim.workspace_reuse).toBeUndefined();
  });

  // This gateway hands no additional repository, so any on record is one the
  // claim is without.
  test.each([
    [
      "pinned",
      (sessionId: string) =>
        db.insert(schema.sessionRepositoryPins).values({
          sessionId,
          repositoryId: "other",
          gitCommit: "a".repeat(40),
        }),
    ],
    [
      "attached and since detached",
      // The row alone: no attempt or receipt behind it.
      (sessionId: string) =>
        client.exec(`SET session_replication_role = replica;
          INSERT INTO session_repository_attachments
            (session_id, repository_id, attempt_id, branch, status, git_commit, receipt_id, settled_at)
          VALUES ('${sessionId}', 'other', 'att', 'b', 'attached', '${"a".repeat(40)}', gen_random_uuid(), now());
          SET session_replication_role = origin;`),
    ],
  ])("not where a repository was %s", async (_name, record) => {
    const { claim } = await nextClaim({}, asking, record);

    expect(claim.restore).not.toBeNull();
    expect(claim.workspace_reuse).toBeUndefined();
  });

  test.each([
    ["a worker that does not ask", {}, undefined],
    ["another revision", { revision: 1 }, asking],
    ["another manifest", { manifestSha256: "b".repeat(64) }, asking],
    ["another worker image", { image: "sha256:other" }, asking],
    // What a stop by a control-host that knows no stamp leaves behind.
    ["a session moved on since", { sessionRevision: -1 }, asking],
    // Another claim since, by a control-host that clears no stamp.
    ["a seal older than the last attempt", { attemptId: "att-older" }, asking],
  ])("not for %s", async (_name, stamp, capabilities) => {
    const { sessionId, claim } = await nextClaim(stamp, capabilities);

    expect(claim.restore).not.toBeNull();
    expect(claim.workspace_reuse).toBeUndefined();
    expect((await row(sessionId)).workspaceStamp).toBeNull();
  });
});

describe("a seal through a resume", () => {
  test.each([
    ["follows the revision of a resume from a park", "awaiting_input", 0, 1],
    ["stays behind a resume from a person's pause", null, 0, 0],
    ["stays behind where the session had moved on", "awaiting_input", -1, -1],
  ] as const)("%s", async (_name, pauseReason, sealedAt, moved) => {
    const worker = await claimed();
    const { sessionId } = worker;
    await commit(worker);
    await stamped(sessionId, {
      admissionState: "paused",
      pauseReason,
      status: "idle",
      executionId: null,
      podId: null,
    });
    const held = await row(sessionId);
    await db
      .update(sessions)
      .set({
        workspaceStamp: {
          ...STAMP,
          sessionRevision: held.revision + sealedAt,
        },
      })
      .where(eq(sessions.id, sessionId));

    const resumed = await createPostgresSessionControl(db).resumeAtomic({
      principal: { ownerId: held.ownerId as string },
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      expectedRevision: held.revision,
      now: new Date(),
    });

    expect(resumed.outcome).toBe("accepted");
    const after = await row(sessionId);
    expect(after.revision).toBe(held.revision + 1);
    expect(after.workspaceStamp?.sessionRevision).toBe(held.revision + moved);
  });
});

describe("a workspace stamp is cleared", () => {
  test("by a checkpoint that moves the pointer on", async () => {
    const worker = await claimed();
    await stamped(worker.sessionId);

    await commit(worker);

    expect((await row(worker.sessionId)).workspaceStamp).toBeNull();
  });

  test("when the volume is removed, and kept when its removal fails", async () => {
    const { sessionId } = await claimed();
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: async () => {
        throw new Error("not used");
      },
    });
    const finish = async (outcome: "removed" | "released") => {
      await stamped(sessionId, { workspaceReclaimId: "claim" });
      await store.finishWorkspaceReclaim({
        sessionId,
        claimId: "claim",
        outcome,
      });
      return (await row(sessionId)).workspaceStamp;
    };

    expect(await finish("released")).toEqual(STAMP);
    expect(await finish("removed")).toBeNull();
  });

  test("by an emergency stop", async () => {
    const { sessionId } = await claimed();
    await stamped(sessionId);

    await db.transaction((tx) =>
      stopJoiningSession(tx as Database, sessionId, {
        turnsCut: async () => {},
        queuedInputCancelled: async () => {},
        notices: {} as SessionStopParticipation["notices"],
      }),
    );

    expect((await row(sessionId)).workspaceStamp).toBeNull();
  });

  test.each(["pauseAtomic", "terminateAtomic"] as const)(
    "by a person's %s",
    async (command) => {
      const { sessionId } = await claimed();
      await stamped(sessionId);
      const held = await row(sessionId);

      await createPostgresSessionControl(db)[command]({
        principal: { ownerId: held.ownerId as string },
        sessionId,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        expectedRevision: held.revision,
        reason: null,
        now: new Date(),
      });

      expect((await row(sessionId)).workspaceStamp).toBeNull();
    },
  );

  test("by a revoked execution grant", async () => {
    const { sessionId } = await claimed();
    await stamped(sessionId);

    const revoked = await revokeExecutionAtomic(db, {
      sessionId,
      reason: "access withdrawn",
      now: new Date(),
    });

    expect(revoked.outcome).toBe("revoked");
    expect((await row(sessionId)).workspaceStamp).toBeNull();
  });

  test("by a recovery decision, whichever it is", async () => {
    const { sessionId } = await claimed();
    await stamped(sessionId, {
      admissionState: "stopped",
      status: "stopped",
      executionId: null,
      podId: null,
    });
    const held = await row(sessionId);

    const decided = await createPostgresSessionControl(db).decideRecoveryAtomic(
      {
        principal: { ownerId: held.ownerId as string },
        sessionId,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        decision: {
          decision: "start_fresh",
          expected_revision: held.revision,
          reason: "the volume is not to be trusted",
        },
        now: new Date(),
      },
    );

    expect(decided.outcome).toBe("accepted");
    expect((await row(sessionId)).workspaceStamp).toBeNull();
  });
});
