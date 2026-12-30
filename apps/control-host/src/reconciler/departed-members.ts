import type { AccessEnds } from "@werft-ai/platform";
import type { ReconcilerLogger } from "./reconcile.ts";

/**
 * Settles what is left of the access of people who left: those kept from
 * signing in whom the workspace can do without now are disabled, what a
 * disabled person still has is ended, and what is theirs alone is deleted once
 * past its days. Each step runs though one before it fails. A dry pass
 * changes nothing.
 */
export async function runDepartedMembers(input: {
  logger: ReconcilerLogger;
  dryRun: boolean;
  ends: Pick<AccessEnds, "disableBlocked" | "endLeftovers">;
  deleteTraces(): Promise<number>;
  purgeMemory(): Promise<number>;
}): Promise<void> {
  if (input.dryRun) return;
  const { ends, logger } = input;
  for (const [step, run] of [
    ["blocked members disabled", ends.disableBlocked],
    ["disabled members' leftovers ended", ends.endLeftovers],
    ["departed members' photos and marks deleted", input.deleteTraces],
    ["departed members' memory files deleted", input.purgeMemory],
  ] as const) {
    try {
      const count = await run();
      if (count > 0) logger.info("Departed members settled", { step, count });
    } catch (error) {
      logger.warn("Departed members were not settled", {
        step,
        error: String(error),
      });
    }
  }
}
