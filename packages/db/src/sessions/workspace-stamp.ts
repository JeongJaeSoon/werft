import { randomBytes } from "node:crypto";
import type { WorkerFence } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, turns, workerLaunches } from "../schema.ts";
import { acquireFence } from "./fence.ts";
import { readCheckpointPointer } from "./worker-unit-of-work.ts";

export type WorkspaceStampRequest = {
  revision: number;
  manifestSha256: string;
  fingerprint: string;
  instructionsCommit?: string;
};

/**
 * Records that the attempt's workspace volume is what `revision` restores, in
 * one transaction with the fence: the attempt still holds its lease, that is
 * still the pointer, and no turn is under way. The nonce, or null where it
 * is not so.
 */
export function sealWorkspaceStamp(
  db: Database,
  fence: WorkerFence,
  request: WorkspaceStampRequest,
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
    const [launch] = await tx
      .select({ image: workerLaunches.image })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, session.executionId));
    if (launch === undefined) return null;
    const nonce = randomBytes(32).toString("hex");
    await tx
      .update(sessions)
      .set({
        workspaceStamp: { ...request, nonce, image: launch.image },
      })
      .where(eq(sessions.id, session.id));
    return nonce;
  });
}
