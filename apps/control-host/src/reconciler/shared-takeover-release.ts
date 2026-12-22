import type { ReconcilerLogger } from "./reconcile.ts";

/**
 * Clears the takeover mark off shared sessions, the ones an older release
 * left when it disabled a member. Every pass looks, so a replica not yet
 * upgraded that sets one meanwhile is cleaned up too; finding none is one
 * look at the marked sessions' index. A dry pass changes nothing.
 */
export async function runSharedTakeoverRelease(input: {
  logger: ReconcilerLogger;
  dryRun: boolean;
  release: () => Promise<number>;
}): Promise<number> {
  if (input.dryRun) return 0;
  const released = await input.release();
  if (released > 0) {
    input.logger.info("Shared sessions released from takeover", {
      sessions: released,
    });
  }
  return released;
}
