import type { Database } from "@werft-ai/db";
import { scanMemorySecrets } from "@werft-ai/db/memory-secrets";
import { memorySecretLines } from "@werft-ai/platform";
import { FILE_LIMIT_MS, secretRulesVersion } from "@werft-ai/system";
import type { ReconcilerLogger } from "./reconcile.ts";

// The pass is 60s (PASS_LOOP_ROLES.reconciler), and 10,000 files of a few KB
// take some seconds: what a pass leaves, the next takes up.
const BUDGET_MS = 5_000;
const PAGE_SIZE = 100;

/**
 * Looks for secrets in the memory files that were not looked through as they
 * stand, by the check a file is saved by. Every stored file is, once the rules
 * of that check change. Who is told of them is the `slack` role's.
 */
export async function runMemorySecretScan(input: {
  db: Database;
  dryRun: boolean;
  logger: ReconcilerLogger;
}): Promise<void> {
  const { db, dryRun, logger } = input;
  if (dryRun) return;
  try {
    const { files, found, unchecked } = await scanMemorySecrets(db, {
      rules: secretRulesVersion(),
      budgetMs: BUDGET_MS,
      pageSize: PAGE_SIZE,
      // Nothing else waits on this thread.
      linesOf: (body) =>
        memorySecretLines(body, { timeLimitMs: FILE_LIMIT_MS }),
    });
    if (files === 0) return;
    logger.info("Memory files looked through for secrets", {
      files_count: files,
      found_count: found,
      unchecked_count: unchecked,
    });
  } catch (error) {
    // By its name alone: a message may quote what was written.
    logger.warn("Memory files not looked through for secrets", {
      error: error instanceof Error ? error.name : "error",
    });
  }
}
