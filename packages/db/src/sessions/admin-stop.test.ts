import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { RecoveryDecisionRequest } from "@werft-ai/contracts";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, sessions, turns } from "../schema.ts";
import type { TestWorker } from "../testing/gateway.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { startFreshOffered } from "./recovery-control.ts";
import { RESTORE_FAILURE_LIMIT } from "./restore-failures.ts";

// A terminate closes the session. One an older image ended is still `stopped`
// or `recovery_required`, and there an admin's stop (POST
// /v1/admin/sessions/{id}/terminate) differs from a requester's own: only
// the admin's keeps resume and start_fresh refused.

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: randomUUID(),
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
let db: Database;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
}, 60_000);

afterEach(async () => {
  await client.close();
});

type Session = TestWorker & { sessionId: string; ownerId: string };

const REASON = "Leaked a customer list into the thread";

async function row(id: string) {
  const [found] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (!found) throw new Error("session vanished");
  return found;
}

async function runningFirstTurn(): Promise<Session> {
  const ownerId = randomUUID();
  const worker = await claimedSession(db, gateway, { ownerId });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return { ...worker, ownerId };
}

async function completedFirstTurn(options: {
  checkpoint: boolean;
}): Promise<Session> {
  const worker = await runningFirstTurn();
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: "1",
    finalize_key: "fin",
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: options.checkpoint
      ? {
          revision: 0,
          manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${randomUUID().replaceAll("-", "")}/manifest.json`,
          manifest_sha256: createHash("sha256")
            .update(randomUUID())
            .digest("hex"),
        }
      : null,
  });
  return worker;
}

/**
 * A session whose first turn completed, then stopped by a terminate and
 * seen gone: with the turn's checkpoint it can be resumed; without one only
 * start_fresh brings it back.
 */
async function stopped(options: {
  checkpoint: boolean;
  adminReason?: string;
}): Promise<Session> {
  const session = await completedFirstTurn(options);
  await endedByOlderImage(session, "stopped", options.adminReason);
  return session;
}

/** Terminated and seen gone, then left where an older image left it. */
async function endedByOlderImage(
  session: Session,
  admissionState: "stopped" | "recovery_required",
  adminReason?: string,
) {
  const result = await terminate(session, adminReason);
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  await confirmExecutionGone(db, session.executionId);
  expect((await row(session.sessionId)).admissionState).toBe("closed");
  await db
    .update(sessions)
    .set({ admissionState })
    .where(eq(sessions.id, session.sessionId));
}

/**
 * A terminate that lands while a turn runs, then the execution seen gone:
 * the turn is unknown and the session waits in recovery_required. With a
 * checkpoint, the turn is the second, behind a completed first.
 */
async function lostMidTurn(options: {
  checkpoint: boolean;
  adminReason?: string;
}): Promise<Session> {
  const session = options.checkpoint
    ? await completedFirstTurn(options)
    : await runningFirstTurn();
  if (options.checkpoint) {
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: { ownerId: session.ownerId },
      sessionId: session.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "second input",
    });
    if (appended.outcome !== "accepted") throw new Error(appended.outcome);
    const next = await gateway.nextInput(session.principal, session.scope);
    if (!next.input) throw new Error("no second input delivered");
  }
  await endedByOlderImage(session, "recovery_required", options.adminReason);
  return session;
}

/** startFreshOffered as the thread's notice reads it, for the unknown turn. */
async function offered(session: Session) {
  const [found] = await db
    .select({ offered: startFreshOffered })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(turns.sessionId, session.sessionId),
        eq(turns.status, "outcome_unknown"),
      ),
    );
  return found?.offered;
}

async function terminate(session: Session, adminReason?: string) {
  return createPostgresSessionControl(db).terminateAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    expectedRevision: (await row(session.sessionId)).revision,
    reason: adminReason ?? null,
    ...(adminReason === undefined ? {} : { adminReason }),
    now: new Date(),
  });
}

async function resume(session: Session) {
  return createPostgresSessionControl(db).resumeAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    expectedRevision: (await row(session.sessionId)).revision,
    now: new Date(),
  });
}

async function decide(
  session: Session,
  decision: (revision: number) => RecoveryDecisionRequest,
) {
  return createPostgresSessionControl(db).decideRecoveryAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    decision: decision((await row(session.sessionId)).revision),
    now: new Date(),
  });
}

function startFresh(session: Session) {
  return decide(session, (revision) => ({
    decision: "start_fresh",
    expected_revision: revision,
    reason: "go on",
  }));
}

function abandon(session: Session) {
  return decide(session, (revision) => ({
    decision: "abandon",
    expected_revision: revision,
    target_turn_id: "2",
    reason: "reviewed",
  }));
}

function retryRestore(session: Session) {
  return decide(session, (revision) => ({
    decision: "retry_restore",
    expected_revision: revision,
    reason: "fixed",
  }));
}

async function receiptResumable(receiptId: string) {
  const [receipt] = await db
    .select({ result: receipts.result })
    .from(receipts)
    .where(eq(receipts.id, receiptId));
  return (receipt?.result as { resumable?: boolean } | null)?.resumable;
}

async function detail(session: Session) {
  const read = await createPostgresSessionReader(db).getSession(
    session.ownerId,
    session.sessionId,
  );
  if (!read) throw new Error("session not read");
  return read;
}

describe("resume after a terminate", () => {
  test("a requester's own terminate leaves the session resumable", async () => {
    const session = await stopped({ checkpoint: true });
    expect((await row(session.sessionId)).adminStop).toBeNull();
    expect((await detail(session)).admin_termination).toBeNull();
    expect((await resume(session)).outcome).toBe("accepted");
    expect((await row(session.sessionId)).admissionState).toBe("active");
  });

  test("an admin's terminate refuses resume, and says when and why", async () => {
    const session = await stopped({ checkpoint: true, adminReason: REASON });
    const stop = (await row(session.sessionId)).adminStop;
    expect(stop?.reason).toBe(REASON);
    expect((await detail(session)).admin_termination).toEqual({
      at: stop?.at ?? "",
      reason: REASON,
    });
    expect((await resume(session)).outcome).toBe("admin_terminated");
    expect((await row(session.sessionId)).admissionState).toBe("stopped");
  });

  test("an admin's terminate of a session its requester already stopped closes it, and says why", async () => {
    const session = await stopped({ checkpoint: true });
    expect((await terminate(session, REASON)).outcome).toBe("accepted");
    const after = await row(session.sessionId);
    expect(after.admissionState).toBe("closed");
    expect((await detail(session)).admin_termination?.reason).toBe(REASON);
    expect((await resume(session)).outcome).not.toBe("accepted");
  });
});

describe("start_fresh after a terminate", () => {
  test("a requester's own terminate of a session with no restore point leaves start_fresh", async () => {
    const session = await stopped({ checkpoint: false });
    expect((await resume(session)).outcome).toBe("checkpoint_unavailable");
    expect((await detail(session)).start_fresh_available).toBe(true);
    expect((await startFresh(session)).outcome).toBe("accepted");
  });

  test("an admin's terminate refuses start_fresh and stops offering it", async () => {
    const session = await stopped({ checkpoint: false, adminReason: REASON });
    expect((await detail(session)).start_fresh_available).toBe(false);
    expect((await startFresh(session)).outcome).toBe("admin_terminated");
    expect((await row(session.sessionId)).admissionState).toBe("stopped");
  });

  test("a requester's own terminate of a running turn leaves its unknown turn start_fresh", async () => {
    const session = await lostMidTurn({ checkpoint: false });
    expect(await offered(session)).toBe(true);
    expect((await detail(session)).start_fresh_available).toBe(true);
    expect((await startFresh(session)).outcome).toBe("accepted");
  });

  test("an admin's terminate of a running turn leaves its unknown turn no start_fresh", async () => {
    const session = await lostMidTurn({
      checkpoint: false,
      adminReason: REASON,
    });
    expect(await offered(session)).toBe(false);
    expect((await detail(session)).start_fresh_available).toBe(false);
    expect((await startFresh(session)).outcome).toBe("admin_terminated");
    expect((await row(session.sessionId)).admissionState).toBe(
      "recovery_required",
    );
  });
});

describe("what a recovery decision reports as resumable", () => {
  test("abandon on a requester's own terminate leaves the session resumable", async () => {
    const session = await lostMidTurn({ checkpoint: true });
    const abandoned = await abandon(session);
    if (abandoned.outcome !== "accepted") throw new Error(abandoned.outcome);
    expect((await row(session.sessionId)).admissionState).toBe("stopped");
    expect(await receiptResumable(abandoned.response.receipt_id)).toBe(true);
  });

  test("abandon on an admin's terminate stops the session without a way back", async () => {
    const session = await lostMidTurn({
      checkpoint: true,
      adminReason: REASON,
    });
    const abandoned = await abandon(session);
    if (abandoned.outcome !== "accepted") throw new Error(abandoned.outcome);
    expect((await row(session.sessionId)).admissionState).toBe("stopped");
    expect(await receiptResumable(abandoned.response.receipt_id)).toBe(false);
  });
});

describe("retry_restore after a terminate", () => {
  // The state is written by hand: a session its restores failed is never one
  // an admin's terminate can reach, so the refusal is a guard, not a path.
  async function restoreFailed(adminReason?: string) {
    const session = await stopped({ checkpoint: true });
    await db
      .update(sessions)
      .set({
        status: "failed",
        admissionState: "recovery_required",
        restoreFailureCount: RESTORE_FAILURE_LIMIT,
        ...(adminReason === undefined
          ? {}
          : {
              adminStop: { at: new Date().toISOString(), reason: adminReason },
            }),
      })
      .where(eq(sessions.id, session.sessionId));
    return session;
  }

  test("a restore its failures stopped can be retried when no admin stopped it", async () => {
    const session = await restoreFailed();
    expect((await retryRestore(session)).outcome).toBe("accepted");
  });

  test("a restore its failures stopped cannot be retried once an admin stopped it", async () => {
    const session = await restoreFailed(REASON);
    expect((await retryRestore(session)).outcome).toBe("admin_terminated");
    expect((await row(session.sessionId)).admissionState).toBe(
      "recovery_required",
    );
  });
});
