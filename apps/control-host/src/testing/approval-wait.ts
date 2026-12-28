// Test fixtures only: a session whose turn waits for a person to allow a tool
// call, as its worker, the reconciler's passes and the person's answer leave
// it.
import { randomUUID } from "node:crypto";
import type { SessionId } from "@werft-ai/contracts";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  type Database,
  expireParkedGroups,
  parkDueRequests,
  pendingRequests,
} from "@werft-ai/db";
import {
  TEST_WORKER_OPTIONS,
  testWorkerGateway,
} from "@werft-ai/db/testing/gateway";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import { type Caller, createPendingRequestService } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { testCatalog } from "./catalog.ts";

const PASS = { limit: 100, dryRun: false };
const past = () => new Date(Date.now() - 1_000);

/** Its queued turn runs, and asks whether it may call a tool. */
export async function approvalWait(db: Database, sessionId: SessionId) {
  const gateway = testWorkerGateway(db, testCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
    options: {
      ...TEST_WORKER_OPTIONS,
      pendingTtlMs: 1_800_000,
      timedPark: async () => ({
        parkAfterMs: 300_000,
        parkedTtlMs: 604_800_000,
      }),
    },
  });
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  if (!input) throw new Error("the session has no turn to run");
  const requestId = `req_${randomUUID()}`;
  const attempt = worker.scope.attempt_id;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: input.turn_id,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: {
      kind: "permission",
      tool: "Bash",
      input: { command: "rm the-old-report" },
    },
    announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
    checkpoint: {
      revision: 0,
      manifest_ref: `sessions/${sessionId}/checkpoints/${"0".repeat(10)}/${attempt}/${randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "c".repeat(64),
      answers_through: 0,
    },
    timed_park: true,
  });
  const request = eq(pendingRequests.requestId, requestId);

  return {
    /** Nobody answered in the time its worker waits for: that one is gone. */
    async park() {
      await db.update(pendingRequests).set({ parkAt: past() }).where(request);
      await parkDueRequests(db, PASS);
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: worker.executionId,
        now: new Date(),
      });
    },

    /** The worker, still there, ends the turn as a denial has it do. */
    async stopped() {
      await gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: input.turn_id,
        finalize_key: `${attempt}:${input.turn_id}`,
        final_source_sequence: 0,
        terminal: {
          status: "interrupted",
          reason: "interrupted",
          result: null,
          usage: null,
        },
        checkpoint: {
          revision: 0,
          manifest_ref: `sessions/${sessionId}/checkpoints/${"0".repeat(10)}/${attempt}/${randomUUID().replaceAll("-", "")}/manifest.json`,
          manifest_sha256: "c".repeat(64),
        },
      });
    },

    /** Nor in the days a parked request stays open. */
    async lapse() {
      await db
        .update(pendingRequests)
        .set({ expiresAt: past() })
        .where(request);
      await expireParkedGroups(db, PASS);
    },

    answer: (by: Caller, decision: "allow" | "deny") =>
      createPendingRequestService({
        authorization: databasePolicy(db),
        store: createPostgresPendingRequests(db),
      }).answer(by, sessionId, {
        idempotencyKey: randomUUID(),
        body: { request_id: requestId, kind: "permission", decision },
      }),
  };
}
