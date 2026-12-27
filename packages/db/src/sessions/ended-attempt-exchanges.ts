import {
  chargeSettledUsage,
  endedAttemptSettlement,
  type ModelRateBook,
  PRICE_VERSION,
  type PricedBy,
  type ProviderUsage,
  priceSettledUsage,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import {
  type EndedAttemptExchange,
  endedAttemptExchanges,
  lockProviderExchange,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { providerExchanges } from "../schema.ts";
import { recordProviderUsageIn } from "./usage-report.ts";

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
 * after this one replaces the estimate. A dry run says what would be settled,
 * priced as a metered session's, and changes nothing.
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
          const recorded = await settleEstimatedIn(tx, still);
          return recorded.outcome === "recorded" ? recorded.line : null;
        });
    if (line === null) continue;
    lines.push(line);
    input.onSettled?.(line);
  }
  return lines;
}

/**
 * Settles one call no report settled at endedAttemptSettlement's estimate of
 * `row.reserve`, as a report would: its usage row marked estimated, its cost
 * added to the session's, its exchange row and any budget hold taken off.
 * In the caller's transaction, under the exchange's lock, once the caller
 * judged the row still open and unreported.
 */
export async function settleEstimatedIn(
  tx: Database,
  row: EndedAttemptExchange,
): Promise<
  | { outcome: "recorded"; line: EndedAttemptSettledLine }
  | { outcome: "replayed" | "conflict" | "unknown_attempt" }
> {
  const usage = endedAttemptSettlement(row.reserve);
  const recorded = await recordProviderUsageIn(tx, {
    exchangeId: row.exchangeId,
    sessionId: row.sessionId,
    attemptId: row.attemptId,
    usage,
    priceFor: (session) => chargeSettledUsage(usage, session),
    priceVersion: PRICE_VERSION,
  });
  if (recorded.outcome !== "recorded") return { outcome: recorded.outcome };
  return {
    outcome: "recorded",
    line: {
      exchangeId: row.exchangeId,
      sessionId: row.sessionId,
      attemptId: row.attemptId,
      usage,
      costUsd: recorded.costUsd,
      pricedBy: recorded.pricedBy,
    },
  };
}

/**
 * Settles a call whose end stayed unknown at `costUsd`, what its budget held,
 * as a report of its whole reserve would: the session's cost and the budget
 * then say the same. In the caller's transaction, under the exchange's lock.
 * False when no open row of the call is left.
 */
export async function settleAtHeldIn(
  tx: Database,
  call: { exchangeId: string; costUsd: number },
): Promise<boolean> {
  const [row] = await tx
    .select({
      sessionId: providerExchanges.sessionId,
      attemptId: providerExchanges.attemptId,
      reserve: providerExchanges.reserve,
    })
    .from(providerExchanges)
    .where(eq(providerExchanges.exchangeId, call.exchangeId));
  if (!row) return false;
  const usage = { ...row.reserve, estimated: true };
  const recorded = await recordProviderUsageIn(tx, {
    exchangeId: call.exchangeId,
    sessionId: row.sessionId,
    attemptId: row.attemptId,
    usage,
    priceFor: (session) => ({
      ...chargeSettledUsage(usage, session),
      ...(session.unmetered
        ? { convertedUsd: call.costUsd }
        : { costUsd: call.costUsd }),
    }),
    priceVersion: PRICE_VERSION,
  });
  return recorded.outcome === "recorded" || recorded.outcome === "replayed";
}

function dryLine(row: {
  exchangeId: string;
  sessionId: string;
  attemptId: string;
  reserve: ProviderUsage;
  rates: ModelRateBook;
}): EndedAttemptSettledLine {
  const usage = endedAttemptSettlement(row.reserve);
  const priced = priceSettledUsage(
    usage,
    row.reserve.model,
    "public",
    row.rates,
  );
  return {
    exchangeId: row.exchangeId,
    sessionId: row.sessionId,
    attemptId: row.attemptId,
    usage,
    costUsd: priced.costUsd,
    pricedBy: priced.pricedBy,
  };
}
