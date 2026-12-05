import type { EndedAttemptSettledLine } from "@werft-ai/db";
import {
  type ReconcilerEnvironment,
  type ReconcilerLogger,
  reconcilerSettings,
} from "./reconcile.ts";

/**
 * Settles, at most the batch size, the calls of ended attempts that no report
 * settled once their lease ran out (settleEndedAttemptExchanges), and logs
 * each as it commits: money moved without a report.
 */
export async function runEndedAttemptExchangeSettle(input: {
  environment?: ReconcilerEnvironment;
  logger: ReconcilerLogger;
  settle(options: {
    dryRun: boolean;
    limit: number;
    onSettled: (line: EndedAttemptSettledLine) => void;
  }): Promise<EndedAttemptSettledLine[]>;
}): Promise<EndedAttemptSettledLine[]> {
  const { limit, dryRun } = reconcilerSettings(
    input.environment ?? process.env,
  );
  return input.settle({
    dryRun,
    limit,
    onSettled: (line) =>
      input.logger.warn(
        "Provider exchange of an ended attempt settled as estimated",
        {
          dry_run: dryRun,
          exchange_id: line.exchangeId,
          session_id: line.sessionId,
          attempt_id: line.attemptId,
          model: line.usage.model,
          input_tokens: line.usage.inputTokens,
          output_tokens: line.usage.outputTokens,
          cost_usd: line.costUsd,
          priced_by: line.pricedBy,
        },
      ),
  });
}
