import {
  type ProviderUsageInput,
  type ProviderUsageResult,
  payloadHash,
  priceVersionOf,
  reservationTokens,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import {
  lockProviderExchange,
  reservedCallOf,
  settleProviderExchange,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  MAX_SESSION_COST_USD,
  providerUsage,
  sessions,
} from "../schema.ts";
import { providerUsageColumns } from "./live-columns.ts";

type Priced = ReturnType<ProviderUsageInput["priceFor"]>;

// The cost is rounded up to the column's micro-dollar, or a stream of tiny
// calls would each round away to nothing; clamped to the column, so a runaway
// figure saturates the budget instead of failing the report.
const priceColumns = (priced: Priced, priceVersion: string | undefined) => ({
  costUsd: sql`LEAST(ceil(${priced.costUsd}::numeric * 1000000) / 1000000, ${MAX_SESSION_COST_USD})`,
  pricedBy: priced.pricedBy,
  priceVersion: priceVersion ?? null,
  priceUnknown: priced.pricedBy === "unknown",
});

/**
 * A usage report's writes, in the caller's transaction: what the egress
 * proxy reports for a call, and what the reconciler settles a call at when
 * no report came. One path, so the two never count a call twice: the
 * exchange id keys the usage row. A report of what the call really used
 * replaces an estimate already recorded, once.
 */
export async function recordProviderUsageIn(
  tx: Database,
  input: ProviderUsageInput,
): Promise<ProviderUsageResult> {
  // First, before any row lock: the exchange's ledger row is opened
  // under the same lock, so an open never lands after this report.
  await lockProviderExchange(tx, input.exchangeId);
  // Session and attempt locked in the order every fenced write takes
  // them. No fence beyond the pair: an attempt that has lost its
  // session since the call still made it.
  const [pair] = await tx
    .select({ unmetered: sessions.unmetered })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .where(
      and(eq(sessions.id, input.sessionId), eq(attempts.id, input.attemptId)),
    )
    .limit(1)
    .for("no key update");
  if (!pair) return { outcome: "unknown_attempt" };
  // What the call's open reserved for, read before the settlement deletes it.
  const { priceVersion: reservedWith, ...reserved } = await reservedCallOf(
    tx,
    input,
  );
  const { convertedUsd, ...priced } = input.priceFor(reserved);
  const priceVersion = input.priceVersion && priceVersionOf(priced);
  const tokens = reservationTokens(input.usage);
  // What makes two reports the same call. The price is left out: it
  // may have moved between them.
  const call = {
    exchangeId: input.exchangeId,
    sessionId: input.sessionId,
    attemptId: input.attemptId,
    model: input.usage.model,
    inputTokens: input.usage.inputTokens,
    outputTokens: input.usage.outputTokens,
    cacheCreationInputTokens: input.usage.cacheCreationInputTokens,
    cacheCreation1hInputTokens: input.usage.cacheCreation1hInputTokens,
    cacheReadInputTokens: input.usage.cacheReadInputTokens,
    speed: input.usage.speed,
    inferenceGeo: input.usage.inferenceGeo,
    webSearchRequests: input.usage.webSearchRequests,
    webFetchRequests: input.usage.webFetchRequests,
    codeExecutionRequests: input.usage.codeExecutionRequests,
    estimated: input.usage.estimated,
  };
  const [inserted] = await tx
    .insert(providerUsage)
    .values({
      ...call,
      ...priceColumns(priced, priceVersion),
      requestModel: reserved.requestModel,
      adminZeroed: reserved.unmetered,
    })
    .onConflictDoNothing({ target: providerUsage.exchangeId })
    .returning({
      costUsd: providerUsage.costUsd,
      pricedBy: providerUsage.pricedBy,
    });
  if (inserted === undefined) {
    const [stored] = await tx
      .select(providerUsageColumns)
      .from(providerUsage)
      .where(eq(providerUsage.exchangeId, input.exchangeId));
    if (stored === undefined) return { outcome: "conflict" };
    const was = Object.fromEntries(
      (Object.keys(call) as (keyof typeof call)[]).map((key) => [
        key,
        stored[key],
      ]),
    );
    if (payloadHash(was) === payloadHash(call)) {
      const ledger = await settleProviderExchange(tx, {
        ...input,
        actual: { costUsd: stored.costUsd, tokens, convertedUsd },
      });
      return {
        outcome: "replayed",
        costUsd: stored.costUsd,
        pricedBy: stored.pricedBy,
        ...(ledger.foreignRow ? { ledgerForeignRow: true as const } : {}),
      };
    }
    if (
      !stored.estimated ||
      call.estimated ||
      stored.sessionId !== call.sessionId.toLowerCase() ||
      stored.attemptId !== call.attemptId
    ) {
      return { outcome: "conflict" };
    }
    return correctEstimateIn(tx, input, stored, call, reserved);
  }
  await tx
    .update(sessions)
    .set({
      costUsd: sql`LEAST(${sessions.costUsd} + ${inserted.costUsd}::numeric, ${MAX_SESSION_COST_USD})`,
    })
    .where(eq(sessions.id, input.sessionId));
  const ledger = await settleProviderExchange(tx, {
    ...input,
    actual: { costUsd: inserted.costUsd, tokens, convertedUsd },
  });
  return {
    outcome: "recorded",
    costUsd: inserted.costUsd,
    pricedBy: inserted.pricedBy,
    ...(ledger.foreignRow ? { ledgerForeignRow: true as const } : {}),
    ...(reservedWith !== null &&
    priceVersion !== undefined &&
    reservedWith !== priceVersion
      ? { reservedWithPriceVersion: reservedWith }
      : {}),
  };
}

// Priced as the call was opened: its exchange row went with the estimate,
// which kept the model asked for and the operator's word.
async function correctEstimateIn(
  tx: Database,
  input: ProviderUsageInput,
  estimate: Omit<typeof providerUsage.$inferSelect, "firstHeaderMs">,
  call: Partial<typeof providerUsage.$inferInsert>,
  reserved: Parameters<ProviderUsageInput["priceFor"]>[0],
): Promise<ProviderUsageResult> {
  const { convertedUsd, ...priced } = input.priceFor({
    ...reserved,
    requestModel: estimate.requestModel,
    unmetered: estimate.adminZeroed,
  });
  const [corrected] = await tx
    .update(providerUsage)
    .set({
      ...call,
      ...priceColumns(priced, input.priceVersion && priceVersionOf(priced)),
    })
    .where(eq(providerUsage.exchangeId, input.exchangeId))
    .returning({ costUsd: providerUsage.costUsd });
  if (!corrected) throw new Error("provider_usage update returned no row");
  await tx
    .update(sessions)
    .set({
      costUsd: sql`LEAST(GREATEST(${sessions.costUsd} - ${estimate.costUsd}::numeric, 0) + ${corrected.costUsd}::numeric, ${MAX_SESSION_COST_USD})`,
    })
    .where(eq(sessions.id, input.sessionId));
  const ledger = await settleProviderExchange(tx, {
    ...input,
    actual: {
      costUsd: corrected.costUsd,
      tokens: reservationTokens(input.usage),
      convertedUsd,
    },
    corrects: true,
  });
  return {
    outcome: "recorded",
    costUsd: corrected.costUsd,
    pricedBy: priced.pricedBy,
    ...(ledger.foreignRow ? { ledgerForeignRow: true as const } : {}),
  };
}
