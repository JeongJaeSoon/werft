import type { JudgmentSettledLine } from "@werft-ai/db";
import { RECONCILER_BATCH_SIZE, type ReconcilerLogger } from "./reconcile.ts";

/**
 * Settles, at most the batch size, the judgment calls that no report settled
 * once their lease ran out (settleExpiredJudgmentExchanges), logging each as
 * it commits: money moved without a report.
 */
export async function runJudgmentExchangeSettle(input: {
  dryRun: boolean;
  logger: ReconcilerLogger;
  settle(options: {
    dryRun: boolean;
    limit: number;
    onSettled: (line: JudgmentSettledLine) => void;
  }): Promise<{ settled: JudgmentSettledLine[]; deleted: number }>;
}): Promise<{ settled: JudgmentSettledLine[]; deleted: number }> {
  const { dryRun } = input;
  const result = await input.settle({
    dryRun,
    limit: RECONCILER_BATCH_SIZE,
    onSettled: (line) =>
      input.logger.warn("Judgment exchange settled as estimated", {
        dry_run: dryRun,
        exchange_id: line.exchangeId,
        judgment_id: line.judgmentId,
        model: line.model,
        input_tokens: line.inputTokens,
        cost_usd: line.costUsd,
        priced_by: line.pricedBy,
      }),
  });
  if (result.deleted > 0) {
    input.logger.info("Judgment exchanges deleted", {
      dry_run: dryRun,
      deleted: result.deleted,
    });
  }
  return result;
}
