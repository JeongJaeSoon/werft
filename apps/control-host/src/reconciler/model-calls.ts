import { RECONCILER_BATCH_SIZE, type ReconcilerLogger } from "./reconcile.ts";

// A day of 50,000 calls takes a third of a second. What a pass leaves is
// taken up by the next, and read call by call until then.
const DAYS_BUDGET_MS = 5_000;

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

/**
 * Adds up the model calls of the days that are over (addUpModelCallDays). A
 * failure is logged and ends nothing else: such a day is read call by call.
 */
export async function runModelCallDays(input: {
  dryRun: boolean;
  logger: ReconcilerLogger;
  addUp(options: {
    budgetMs: number;
  }): Promise<{ added: number; rewritten: number }>;
}): Promise<void> {
  if (input.dryRun) return;
  try {
    const { added, rewritten } = await input.addUp({
      budgetMs: DAYS_BUDGET_MS,
    });
    if (added + rewritten === 0) return;
    input.logger.info("Days of model calls added up", {
      added_count: added,
      rewritten_count: rewritten,
    });
  } catch (error) {
    input.logger.warn("Days of model calls not added up", {
      error: error instanceof Error ? error.name : "error",
    });
  }
}
