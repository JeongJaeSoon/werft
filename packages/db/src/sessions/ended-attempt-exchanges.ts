import {
  endedAttemptSettlement,
  PRICE_VERSION,
  type PricedBy,
  type ProviderUsage,
  priceSettledUsage,
} from "@werft-ai/platform";
import {
  endedAttemptExchanges,
  lockProviderExchange,
} from "../limits/provider-exchanges.ts";
import type { Database } from "../queries.ts";
import { recordProviderUsageIn } from "./worker-unit-of-work.ts";

/** One call of an ended attempt the reconciler settled as estimated. */
export type EndedAttemptSettledLine = {
  exchangeId: string;
  sessionId: string;
  attemptId: string;
  usage: ProviderUsage;
  costUsd: number;
  pricedBy: PricedBy;
};

/**
 * Settles, at most `limit`, the calls of ended attempts that no report
 * settled once their lease ran out (endedAttemptExchanges), each in a
 * transaction of its own and as a report would be: at
 * endedAttemptSettlement's estimate, its usage row marked estimated, its cost
 * added to the session's, its reserve and any budget hold taken off. Without
 * it the reserve stays held for good and the session's later calls are
 * refused for spend it never made. Judged again under the exchange's lock, so
 * a report or another pass that came meanwhile settles it once; a report
 * after this one is refused as a conflict and adds nothing. A dry run says
 * what would be settled, priced as a metered session's, and changes nothing.
 */
export async function settleEndedAttemptExchanges(
  db: Database,
  input: {
    limit: number;
    dryRun: boolean;
    /** Called for each line once its transaction committed (or would). */
    onSettled?: (line: EndedAttemptSettledLine) => void;
  },
): Promise<EndedAttemptSettledLine[]> {
  const rows = await endedAttemptExchanges(db, { limit: input.limit });
  const lines: EndedAttemptSettledLine[] = [];
  for (const row of rows) {
    const line = input.dryRun
      ? dryLine(row)
      : await db.transaction(async (tx) => {
          await lockProviderExchange(tx, row.exchangeId);
          const [still] = await endedAttemptExchanges(tx, {
            limit: 1,
            exchangeId: row.exchangeId,
          });
          if (still === undefined) return null;
          const usage = endedAttemptSettlement(still.reserve);
          const recorded = await recordProviderUsageIn(tx, {
            exchangeId: still.exchangeId,
            sessionId: still.sessionId,
            attemptId: still.attemptId,
            usage,
            priceFor: (session) =>
              session.unmetered
                ? { costUsd: 0, pricedBy: "unmetered" }
                : priceSettledUsage(usage, session.requestModel),
            priceVersion: PRICE_VERSION,
          });
          if (recorded.outcome !== "recorded") return null;
          return {
            exchangeId: still.exchangeId,
            sessionId: still.sessionId,
            attemptId: still.attemptId,
            usage,
            costUsd: recorded.costUsd,
            pricedBy: recorded.pricedBy,
          };
        });
    if (line === null) continue;
    lines.push(line);
    input.onSettled?.(line);
  }
  return lines;
}

function dryLine(row: {
  exchangeId: string;
  sessionId: string;
  attemptId: string;
  reserve: ProviderUsage;
}): EndedAttemptSettledLine {
  const usage = endedAttemptSettlement(row.reserve);
  const priced = priceSettledUsage(usage, row.reserve.model);
  return {
    exchangeId: row.exchangeId,
    sessionId: row.sessionId,
    attemptId: row.attemptId,
    usage,
    costUsd: priced.costUsd,
    pricedBy: priced.pricedBy,
  };
}
