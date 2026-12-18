// Test fixtures only: a worker gateway over the database, and the worker a
// bootstrap claim hands back.
import { createHash } from "node:crypto";
import type { WorkerScope } from "@werft-ai/contracts";
import {
  createWorkerGateway,
  type SessionCatalog,
  type WorkerGateway,
  type WorkerPrincipal,
} from "@werft-ai/platform";
import { createPostgresWorkerUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";

/**
 * A gateway whose checkpoints all verify, with a session budget no test
 * reaches; `deps` adds or replaces what a test needs.
 */
export function testWorkerGateway(
  db: Database,
  catalog: SessionCatalog,
  deps: Partial<Parameters<typeof createWorkerGateway>[0]> = {},
): WorkerGateway {
  return createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog,
    checkpoints: {
      async verify() {
        return { status: "verified" };
      },
    },
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
    },
    ...deps,
  });
}

export type TestWorker = {
  principal: WorkerPrincipal;
  // The bearer token, for the calls that judge it themselves (heartbeat).
  token: string;
  scope: WorkerScope;
  executionId: string;
};

export function workerOf(
  claimed: Awaited<ReturnType<WorkerGateway["bootstrapClaim"]>>,
  executionId: string,
): TestWorker {
  return {
    principal: {
      kind: "session",
      attemptId: claimed.attempt_id,
      sessionId: claimed.session_id,
      leaseEpoch: claimed.lease_epoch,
      executionGeneration: claimed.execution_generation,
      authRevision: claimed.auth_revision,
    },
    token: claimed.session_credential,
    scope: {
      session_id: claimed.session_id,
      turn_id: null,
      attempt_id: claimed.attempt_id,
      lease_epoch: claimed.lease_epoch,
      execution_generation: claimed.execution_generation,
      auth_revision: claimed.auth_revision,
    },
    executionId,
  };
}

/** The checkpoint a test worker leaves at `revision` of the session. */
export const checkpointOf = (sessionId: string, revision: number) => ({
  revision,
  manifest_ref: `manifests/${sessionId}/${revision}`,
  manifest_sha256: createHash("sha256")
    .update(`${sessionId}:${revision}`)
    .digest("hex"),
});

/**
 * The worker ends the turn it holds as completed, with the session's next
 * checkpoint unless `checkpointed` is false.
 */
export async function finishTurn(
  gateway: WorkerGateway,
  worker: TestWorker,
  turnId: string,
  checkpointed = true,
): Promise<void> {
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: checkpointed
      ? checkpointOf(worker.scope.session_id, Number(turnId) - 1)
      : null,
  });
}

/** The worker takes the turn first in line and ends it; the turn's id. */
export async function runNextTurn(
  gateway: WorkerGateway,
  worker: TestWorker,
  checkpointed = true,
): Promise<string> {
  const held = await gateway.nextInput(worker.principal, worker.scope);
  const turnId = held.input?.turn_id;
  if (turnId === undefined) throw new Error("no turn handed over");
  await finishTurn(gateway, worker, turnId, checkpointed);
  return turnId;
}
