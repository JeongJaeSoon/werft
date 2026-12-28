import { type SaveBlock, saveBlockOf } from "@werft-ai/contracts";
import type { CheckpointStateInput } from "@werft-ai/platform";
import type { SessionRow } from "./fence.ts";

type Held = Pick<
  SessionRow,
  "checkpointPendingReason" | "checkpointPendingCause"
>;

/** Why the session's work cannot be saved now; null when nothing holds it. */
export const saveBlockOfRow = (session: Held): SaveBlock | null =>
  saveBlockOf(session.checkpointPendingReason, session.checkpointPendingCause);

export const saveCauseTold = (session: Held): boolean =>
  session.checkpointPendingCause?.told === true;

/**
 * The cause to record with a pending reason. One the thread was told of stays
 * told while the same is reported again.
 */
export function recordedCause(
  session: Held,
  { pendingReason, preparation }: CheckpointStateInput,
): Held["checkpointPendingCause"] {
  const block = saveBlockOf(
    pendingReason ?? null,
    preparation?.status === "rejected" ? preparation.cause : undefined,
  );
  if (block === null) return null;
  const before = saveBlockOfRow(session);
  return saveCauseTold(session) &&
    before?.kind === block.kind &&
    before.path === block.path
    ? { ...block, told: true }
    : block;
}
