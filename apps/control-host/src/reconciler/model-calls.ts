import { RECONCILER_BATCH_SIZE, type ReconcilerLogger } from "./reconcile.ts";

/**
 * Records the model calls nothing said the end of (recordUnreportedModelCalls).
 * A failure is logged and ends nothing else: the money's passes run after it.
 */
export async function runUnreportedModelCalls(input: {
  dryRun: boolean;
  logger: ReconcilerLogger;
  record(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<{ unreported: number }>;
}): Promise<void> {
  const { dryRun, logger } = input;
  try {
    const { unreported } = await input.record({
      dryRun,
      limit: RECONCILER_BATCH_SIZE,
    });
    logger.info("Unreported model calls recorded", {
      dry_run: dryRun,
      unreported_count: unreported,
    });
  } catch (error) {
    logger.warn("Unreported model calls not recorded", {
      error: error instanceof Error ? error.name : "error",
    });
  }
}
