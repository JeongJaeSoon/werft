import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import type { TestWorker } from "../testing/gateway.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

// An admin's stop (POST /v1/admin/sessions/{id}/terminate) against a
// requester's own: only the admin's keeps resume and start_fresh refused.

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

/**
 * A session whose first turn completed, then stopped by a terminate and
 * seen gone: with the turn's checkpoint it can be resumed; without one only
 * start_fresh brings it back.
 */
async function stopped(options: {
  checkpoint: boolean;
  adminReason?: string;
}): Promise<Session> {
  const ownerId = randomUUID();
  const worker = await claimedSession(db, gateway, { ownerId });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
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
  const session = { ...worker, ownerId };
  const result = await terminate(session, options.adminReason);
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  await confirmExecutionGone(db, session.executionId);
  expect((await row(session.sessionId)).admissionState).toBe("stopped");
  return session;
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

async function startFresh(session: Session) {
  return createPostgresSessionControl(db).decideRecoveryAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    decision: {
      decision: "start_fresh",
      expected_revision: (await row(session.sessionId)).revision,
      reason: "go on",
    },
    now: new Date(),
  });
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

  test("an admin's terminate of a session its requester already stopped refuses resume too", async () => {
    const session = await stopped({ checkpoint: true });
    const before = await row(session.sessionId);
    const again = await terminate(session, REASON);
    expect(again.outcome).toBe("accepted");
    const after = await row(session.sessionId);
    expect(after.adminStop?.reason).toBe(REASON);
    // The stop itself changes nothing a client compares.
    expect(after.revision).toBe(before.revision);
    expect((await resume(session)).outcome).toBe("admin_terminated");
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
});
