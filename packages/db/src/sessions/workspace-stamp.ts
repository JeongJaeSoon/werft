import { randomBytes } from "node:crypto";
import { INSTALLATION_CONFIG } from "@werft-ai/contracts";
import {
  attemptRequesterRefusal,
  type WorkerFence,
  type WorkspaceSeal,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  installationConfig,
  launchPlans,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { attemptRequestersOf } from "./attempt-requesters.ts";
import { readCheckpointPointer } from "./checkpoint-pointer.ts";
import { acquireFence } from "./fence.ts";

/** The installation's switch: off, no volume is sealed and no stamp used. */
export async function workspaceReuseOn(tx: Database): Promise<boolean> {
  const [saved] = await tx
    .select({ value: installationConfig.value })
    .from(installationConfig)
    .where(eq(installationConfig.key, "workspace_reuse"));
  return saved === undefined
    ? INSTALLATION_CONFIG.workspace_reuse.default
    : saved.value === true;
}

/**
 * Records that the attempt's workspace volume is what `revision` restores, in
 * one transaction with the fence: the attempt still holds its lease, that is
 * still the pointer, and no turn is under way. The nonce, or null where it
 * is not so.
 */
export function sealWorkspaceStamp(
  db: Database,
  fence: WorkerFence,
  request: WorkspaceSeal,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const fenced = await acquireFence(tx, fence);
    if (fenced.outcome !== "ok") return null;
    const { session } = fenced;
    if (session.executionId === null) return null;
    const pointer = await readCheckpointPointer(tx, session);
    if (
      pointer === null ||
      pointer.revision !== request.revision ||
      pointer.manifestSha256 !== request.manifestSha256
    ) {
      return null;
    }
    const [running] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.sessionId, session.id), eq(turns.status, "running")))
      .limit(1);
    if (running !== undefined) return null;
    const asked = await attemptRequestersOf(tx, {
      sessionId: session.id,
      attemptId: fence.attemptId,
    });
    // `connecting`: an attempt with no turn of its own is not refused here. The
    // worker asks only for a checkpoint it saved itself.
    if (attemptRequesterRefusal(asked, { connecting: true }) !== null) {
      return null;
    }
    const [launch] = await tx
      .select({
        docker: launchPlans.docker,
        image: workerLaunches.image,
        warm: workerLaunches.warm,
      })
      .from(workerLaunches)
      .leftJoin(launchPlans, eq(launchPlans.id, workerLaunches.planId))
      .where(eq(workerLaunches.executionId, session.executionId));
    // An image the launch did not record cannot be matched at the next claim,
    // and a session with Docker has more on disk than its workspace.
    if (launch?.image == null || launch.docker === true) return null;
    // Its volume goes with its Pod.
    if (launch.warm) return null;
    if (!(await workspaceReuseOn(tx))) return null;
    const nonce = randomBytes(32).toString("hex");
    await tx
      .update(sessions)
      .set({
        workspaceStamp: {
          ...request,
          nonce,
          image: launch.image,
          sessionRevision: session.revision,
          attemptId: fence.attemptId,
        },
      })
      .where(eq(sessions.id, session.id));
    return nonce;
  });
}
