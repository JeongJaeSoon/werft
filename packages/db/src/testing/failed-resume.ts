// Test fixtures only: a resuming session whose worker cannot restore its
// checkpoint, and the retry_restore that brings it back.
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { createPostgresSessionControl } from "../index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { availableActions } from "../sessions/available-actions.ts";
import { gatewayFailure, workerOf } from "./gateway.ts";
import { confirmExecutionGone, launchSession } from "./launches.ts";

/** The worker a resume launches restores another revision, and is gone. */
export async function failResumeOf(
  db: Database,
  gateway: WorkerGateway,
  sessionId: string,
) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  if (claimed.restore === null) throw new Error("nothing to restore");
  const worker = workerOf(claimed, launch.executionId);
  await gatewayFailure(
    gateway.ready(worker.principal, {
      ...worker.scope,
      restored_revision: claimed.restore.revision + 1,
    }),
  );
  await confirmExecutionGone(db, launch.executionId);
}

/** Whether the session detail offers retry_restore, and what it answers. */
export async function retryRestoreOf(
  db: Database,
  principal: Caller,
  sessionId: string,
) {
  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!session) throw new Error("no session");
  const { available_actions } = await availableActions(db, session, 0, null);
  const { outcome } = await createPostgresSessionControl(
    db,
  ).decideRecoveryAtomic({
    principal,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    decision: {
      decision: "retry_restore",
      expected_revision: session.revision,
      reason: "the store answers again",
    },
    now: new Date(),
  });
  return {
    stopped: session.admissionState,
    offered: available_actions?.includes("retry_restore"),
    outcome,
  };
}
