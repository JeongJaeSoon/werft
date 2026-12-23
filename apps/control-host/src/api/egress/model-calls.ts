import {
  MODEL_CALL_END_VALUES,
  MODEL_CALL_STREAM_ERROR_VALUES,
} from "@werft-ai/contracts";
import { z } from "zod";
import { withChargedIds } from "./billing-ref.ts";
import type { EgressAuthorizerDeps } from "./deps.ts";
import { problem } from "./http.ts";

/**
 * Where the egress proxy says how a model call ended, apart from the usage
 * report that settles its cost and after it: what is lost or refused here
 * changes no amount. On the authorizer's listener, behind the proxy's own
 * bearer, as that report is.
 */
export const EGRESS_MODEL_CALLS_PATH = "/model-calls";

// What fits the integer column, over eleven days.
const ms = z.number().int().nonnegative().max(999_999_999);

// Four of them add up inside an integer too.
const tokens = z.number().int().nonnegative().max(500_000_000);

const streamErrors = z.enum(MODEL_CALL_STREAM_ERROR_VALUES);

const providerNumber = z
  .string()
  .nullable()
  .transform((id) =>
    id !== null && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null,
  );

// Unknown fields are dropped, not refused: a newer proxy may say more.
const seen = {
  exchange_id: z.uuid(),
  // What runs in a session writes it: one no column can hold is no name.
  model: z
    .string()
    .transform((name) =>
      /^[^\p{Cc}\p{Cs}]{1,256}$/u.test(name) ? name : "unknown",
    ),
  ended_as: z.enum(MODEL_CALL_END_VALUES).exclude(["stopped", "unreported"]),
  http_status: z.number().int().min(100).max(599).nullable(),
  // A provider's own list may grow: a type not on ours is `other`.
  stream_error: z
    .string()
    .nullable()
    .transform((type) =>
      type === null ? null : (streamErrors.safeParse(type).data ?? "other"),
    ),
  provider_request_id: providerNumber,
  provider_message_id: providerNumber,
  tokens: z
    .object({
      input_tokens: tokens,
      output_tokens: tokens,
      cache_creation_input_tokens: tokens,
      cache_read_input_tokens: tokens,
    })
    .nullable(),
  first_header_ms: ms.nullable(),
  duration_ms: ms,
  ended_ago_ms: ms,
  // Records the proxy gave up since the last one it said this in.
  dropped: z.number().int().nonnegative().default(0),
};
const reportSchema = z.preprocess(
  withChargedIds,
  z.union([
    z.object({
      ...seen,
      session_id: z.uuid(),
      attempt_id: z.string().min(1).max(256),
      title: z.boolean().default(false),
    }),
    z.object({ ...seen, judgment_id: z.uuid() }),
    z.object({ ...seen, conversation_call_id: z.uuid() }),
  ]),
);

function ownerOf(report: z.infer<typeof reportSchema>) {
  if ("session_id" in report) {
    return {
      sessionId: report.session_id,
      attemptId: report.attempt_id,
      title: report.title,
    };
  }
  return "judgment_id" in report
    ? { judgmentId: report.judgment_id }
    : { conversationCallId: report.conversation_call_id };
}

export function answerModelCall(
  modelCalls: NonNullable<EgressAuthorizerDeps["modelCalls"]>,
  text: string,
  answerWithin: (
    work: () => Promise<unknown>,
    fields: Record<string, string | undefined>,
  ) => Promise<Response>,
): Promise<Response> | Response {
  let report: z.infer<typeof reportSchema>;
  try {
    report = reportSchema.parse(JSON.parse(text));
  } catch {
    return problem(400, "BAD_REQUEST", "Not a model call's record");
  }
  return answerWithin(
    async () => {
      const outcome = await modelCalls.record({
        exchangeId: report.exchange_id,
        owner: ownerOf(report),
        model: report.model,
        endedAs: report.ended_as,
        httpStatus: report.http_status,
        streamError: report.stream_error,
        providerRequestId: report.provider_request_id,
        providerMessageId: report.provider_message_id,
        ...(report.tokens && {
          inputTokens: report.tokens.input_tokens,
          outputTokens: report.tokens.output_tokens,
          cacheCreationInputTokens: report.tokens.cache_creation_input_tokens,
          cacheReadInputTokens: report.tokens.cache_read_input_tokens,
        }),
        firstHeaderMs: report.first_header_ms,
        durationMs: report.duration_ms,
        endedAgoMs: report.ended_ago_ms,
      });
      if (outcome === "unknown_call") {
        return problem(404, "NOT_FOUND", "No such model call");
      }
      modelCalls.dropped(report.dropped);
      return { outcome };
    },
    { purpose: "model_call" },
  );
}
