import type { ProviderUsage } from "@werft-ai/platform";
import { z } from "zod";
import { withChargedIds } from "./billing-ref.ts";
import type { EgressAuthorizerDeps, EndedProviderCall } from "./deps.ts";

const tokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const usageSchema = z
  .object({
    model: z.string().min(1).max(256),
    input_tokens: tokenCount,
    output_tokens: tokenCount,
    cache_creation_input_tokens: tokenCount,
    cache_creation_1h_input_tokens: tokenCount,
    cache_read_input_tokens: tokenCount,
    // Optional so a proxy from before still reports; its calls
    // may have been fast, so a missing speed is priced high.
    speed: z.string().min(1).max(64).default("unknown"),
    // Before as well; the call may have run in the US.
    inference_geo: z.string().min(1).max(64).default("unknown"),
    web_search_requests: tokenCount.default(0),
    web_fetch_requests: tokenCount.default(0),
    code_execution_requests: tokenCount.default(0),
    estimated: z.boolean(),
  })
  .strict();

// A session's call, one achievement judgment's, which no session pays, or a
// conversation call's, which its budget account pays.
const chargedReportSchema = z.union([
  z
    .object({
      exchange_id: z.string().uuid(),
      session_id: z.string().uuid(),
      attempt_id: z.string().min(1).max(256),
      usage: usageSchema,
    })
    .strict(),
  z
    .object({
      exchange_id: z.string().uuid(),
      judgment_id: z.string().uuid(),
      usage: usageSchema,
    })
    .strict(),
  z
    .object({
      exchange_id: z.string().uuid(),
      conversation_call_id: z.string().uuid(),
      usage: usageSchema,
    })
    .strict(),
]);

/** A report naming who is charged, in id fields or by a grant's ref. */
export const usageReportSchema = z.preprocess(
  withChargedIds,
  chargedReportSchema,
);

/** The report's snake_case usage as the platform counts it. */
export function countedOf(usage: z.infer<typeof usageSchema>): ProviderUsage {
  return {
    model: usage.model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheCreationInputTokens: usage.cache_creation_input_tokens,
    cacheCreation1hInputTokens: usage.cache_creation_1h_input_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens,
    speed: usage.speed,
    inferenceGeo: usage.inference_geo,
    webSearchRequests: usage.web_search_requests,
    webFetchRequests: usage.web_fetch_requests,
    codeExecutionRequests: usage.code_execution_requests,
    estimated: usage.estimated,
  };
}

/** The call a report ends, named as the refusals' store takes it. */
export function endedCallOf(
  report: z.infer<typeof usageReportSchema>,
): EndedProviderCall {
  if ("conversation_call_id" in report) {
    return { conversationCallId: report.conversation_call_id };
  }
  const exchangeId = report.exchange_id;
  return "judgment_id" in report
    ? { exchangeId, judgmentId: report.judgment_id }
    : { exchangeId, sessionId: report.session_id };
}

export async function recordUsage(
  deps: Pick<EgressAuthorizerDeps, "gateway" | "logger">,
  report: z.infer<typeof usageReportSchema>,
  firstHeaderMs: number | undefined,
) {
  const { usage } = report;
  const counted = countedOf(usage);
  if ("conversation_call_id" in report) {
    const priced = await deps.gateway.recordMeteredCallUsage({
      exchangeId: report.exchange_id,
      callId: report.conversation_call_id,
      usage: counted,
    });
    if (priced.pricedBy === "unknown") {
      deps.logger.warn("Conversation call usage has no known price", {
        conversation_call_id: report.conversation_call_id,
        model: usage.model,
      });
    }
    return { cost_usd: priced.costUsd, priced_by: priced.pricedBy };
  }
  if ("judgment_id" in report) {
    const priced = await deps.gateway.recordJudgmentUsage({
      exchangeId: report.exchange_id,
      judgmentId: report.judgment_id,
      usage: counted,
    });
    if (priced.pricedBy === "unknown") {
      deps.logger.warn("Judgment usage has no known price", {
        judgment_id: report.judgment_id,
        model: usage.model,
      });
    }
    return { cost_usd: priced.costUsd, priced_by: priced.pricedBy };
  }
  const priced = await deps.gateway.recordProviderUsage({
    exchangeId: report.exchange_id,
    sessionId: report.session_id,
    attemptId: report.attempt_id,
    usage: counted,
    firstHeaderMs,
  });
  if (priced.pricedBy === "unknown") {
    deps.logger.warn("Provider usage has no known price", {
      session_id: report.session_id,
      model: usage.model,
      speed: usage.speed,
      inference_geo: usage.inference_geo,
    });
  }
  if (priced.ledgerForeignRow) {
    deps.logger.warn("Provider exchange ledger row names another owner", {
      exchange_id: report.exchange_id,
      session_id: report.session_id,
      attempt_id: report.attempt_id,
    });
  }
  if (priced.reservedWithPriceVersion !== undefined) {
    // Two releases' replicas shared the call: its reserve and its
    // settlement read different price data.
    deps.logger.info("Provider usage settled with other price data", {
      exchange_id: report.exchange_id,
      session_id: report.session_id,
      reserved_with: priced.reservedWithPriceVersion,
    });
  }
  return { cost_usd: priced.costUsd, priced_by: priced.pricedBy };
}
