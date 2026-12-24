import { z } from "zod";

import { costUsdSchema } from "../domain/cost.ts";
import {
  MODEL_CALL_KIND_VALUES,
  MODEL_CALL_RESULT_VALUES,
} from "../domain/model-call.ts";
import {
  agentIdSchema,
  opaqueCursorSchema,
  sessionIdSchema,
  timestampSchema,
} from "../shared/index.ts";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Each period as so many buckets of so many seconds, cut on UTC. */
export const MODEL_CALL_PERIODS = {
  "1h": { buckets: 12, seconds: 5 * MINUTE },
  "6h": { buckets: 24, seconds: 15 * MINUTE },
  "24h": { buckets: 24, seconds: HOUR },
  "7d": { buckets: 28, seconds: 6 * HOUR },
  "30d": { buckets: 30, seconds: DAY },
} as const;
export type ModelCallPeriodName = keyof typeof MODEL_CALL_PERIODS;
const PERIOD_VALUES = Object.keys(MODEL_CALL_PERIODS) as [
  ModelCallPeriodName,
  ...ModelCallPeriodName[],
];

/** From this many milliseconds a call counts as slow. */
export const MODEL_CALL_SLOW_MS = 10_000;

const countSchema = z.number().int().nonnegative();
const msSchema = countSchema;

/** The most values one filter takes. */
const FILTER_VALUES_MAX = 50;
const FILTER_VALUE_MAX = 200;

// Repeated in the query: a model's or a connection's own name may hold a comma.
const manyOf = <Value extends z.ZodType>(value: Value) =>
  z.array(value).min(1).max(FILTER_VALUES_MAX).optional();
const nameSchema = z.string().min(1).max(FILTER_VALUE_MAX);

/**
 * What the reads of the model calls share. `scope=me` is the calls of the
 * sessions the caller started and the conversation calls made for them;
 * `scope=all` adds every agent whose usage the caller may read. Whatever is
 * asked, a call in a session or a conversation the caller may not see is in
 * no figure, choice, list or file.
 */
const scopeSchema = z.object({
  scope: z.enum(["me", "all"]),
  period: z.enum(PERIOD_VALUES),
});
const rangeSchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
const filterSchema = z.object({
  result: manyOf(z.enum(MODEL_CALL_RESULT_VALUES)),
  model: manyOf(nameSchema),
  agent_id: manyOf(agentIdSchema),
  connection_id: manyOf(nameSchema),
  kind: manyOf(z.enum(MODEL_CALL_KIND_VALUES)),
  slow: z.stringbool().optional(),
  session_id: sessionIdSchema.optional(),
  conversation_id: z.uuid().optional(),
});

const wholeRange = (
  { from, to }: { from?: Date | undefined; to?: Date | undefined },
  ctx: z.RefinementCtx,
) => {
  if (from === undefined && to === undefined) return;
  if (from !== undefined && to !== undefined && from < to) return;
  ctx.addIssue({
    code: "custom",
    message: "from and to go together, from first",
    path: ["from"],
  });
};

export const modelCallSummaryQuerySchema = scopeSchema
  .extend(rangeSchema.shape)
  .extend(filterSchema.shape)
  .superRefine(wholeRange);
export const modelCallConnectionsQuerySchema = scopeSchema
  .omit({ scope: true })
  .extend(rangeSchema.shape)
  .superRefine(wholeRange);

export const MODEL_CALL_SORT_VALUES = [
  "recent",
  "longest",
  "slowest_first_response",
  "most_tokens",
] as const;
export const MODEL_CALL_PAGE_MAX = 100;
export const modelCallListQuerySchema = scopeSchema
  .extend(rangeSchema.shape)
  .extend(filterSchema.shape)
  .extend({
    sort: z.enum(MODEL_CALL_SORT_VALUES).default("recent"),
    limit: z.coerce.number().int().min(1).max(MODEL_CALL_PAGE_MAX).default(50),
    cursor: opaqueCursorSchema.max(512).optional(),
  })
  .superRefine(wholeRange);

/** Calls by the result a person is shown; one with none has no key. */
const resultCountsSchema = z.partialRecord(
  z.enum(MODEL_CALL_RESULT_VALUES),
  countSchema,
);
const latencySchema = z
  .object({
    // null with no call that had an answer.
    p50_ms: msSchema.nullable(),
    p95_ms: msSchema.nullable(),
  })
  .strict();
const tokensSchema = z
  .object({
    input: countSchema,
    output: countSchema,
    cache_creation: countSchema,
    cache_read: countSchema,
  })
  .strict();
const periodSchema = z
  .object({ since: timestampSchema, until: timestampSchema })
  .strict();

/** `results` is empty for a value the other filters leave no call of. */
const choiceSchema = z
  .object({
    key: z.string().nullable(),
    // The name it goes by now; null when it has none any more.
    label: z.string().nullable(),
    results: resultCountsSchema,
  })
  .strict();

/** GET /v1/usage/model-calls/summary: the figures, the graph and the filters. */
export const modelCallSummaryResponseSchema = z
  .object({
    period: periodSchema,
    refreshed_at: timestampSchema,
    // Every bucket of the period in order, one with no call too.
    buckets: z.array(
      z
        .object({
          since: timestampSchema,
          results: resultCountsSchema,
          tokens: tokensSchema,
          first_response: latencySchema,
        })
        .strict(),
    ),
    first_response: latencySchema,
    // Of the period, whatever the filters keep.
    period_call_count: countSchema,
    // What each filter would keep, under the others.
    filters: z
      .object({
        results: resultCountsSchema,
        slow: countSchema,
        models: z.array(choiceSchema),
        agents: z.array(choiceSchema),
        connections: z.array(choiceSchema),
        kinds: z.array(choiceSchema),
      })
      .strict(),
  })
  .strict();

/** GET /v1/usage/model-calls/duration, on the summary's query. */
export const modelCallDurationResponseSchema = z
  .object({ p50_ms: msSchema.nullable() })
  .strict();

const failuresSchema = z.object({
  // Those whose end is known: what a share of them is of.
  call_count: countSchema,
  busy_count: countSchema,
  failed_count: countSchema,
});

/**
 * GET /v1/usage/model-calls/connections: how each connection did, by every
 * call the caller may see; no filter narrows it. A workspace's admin is told
 * its connections with no call too, and anyone else none of a connection
 * whose calls they may not see.
 */
export const modelCallConnectionsResponseSchema = z
  .object({
    period: periodSchema,
    refreshed_at: timestampSchema,
    connections: z.array(
      failuresSchema
        .extend({
          connection_id: z.string(),
          label: z.string().nullable(),
          // With those of an unknown end.
          every_count: countSchema,
          first_response_p50_ms: msSchema.nullable(),
          models: z.array(
            failuresSchema
              .extend({
                model: z.string(),
                last_failed_at: timestampSchema.nullable(),
                succeeded_since: countSchema,
              })
              .strict(),
          ),
          busy_hours: z.array(
            failuresSchema
              .extend({ model: z.string(), hour: timestampSchema })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict();

export const modelCallSchema = z
  .object({
    id: z.string(),
    ended_at: timestampSchema,
    result: z.enum(MODEL_CALL_RESULT_VALUES),
    kind: z.enum(MODEL_CALL_KIND_VALUES),
    model: z.string(),
    connection_id: z.string().nullable(),
    connection_label: z.string().nullable(),
    agent_id: agentIdSchema.nullable(),
    agent_label: z.string().nullable(),
    session_id: sessionIdSchema.nullable(),
    conversation_id: z.uuid().nullable(),
    // The session's title or the channel's name; null for neither.
    place_label: z.string().nullable(),
    // The number of its turn and of the call in it, from 1.
    turn_sequence: countSchema.nullable(),
    turn_call: countSchema.nullable(),
    // null unless a successful answer began.
    tokens: tokensSchema.nullable(),
    first_response_ms: msSchema.nullable(),
    duration_ms: msSchema.nullable(),
  })
  .strict();

/** GET /v1/usage/model-calls. */
export const modelCallListResponseSchema = z
  .object({
    items: z.array(modelCallSchema),
    next_cursor: opaqueCursorSchema.nullable(),
  })
  .strict();

/** GET /v1/usage/model-calls/{id}: 404 for a call the caller may not see. */
export const modelCallDetailResponseSchema = z
  .object({
    call: modelCallSchema,
    http_status: z.number().int().nullable(),
    provider_request_id: z.string().nullable(),
    attempt_id: z.string().nullable(),
    conversation_turn_id: z.uuid().nullable(),
    // For a workspace's admin alone, of a session's call.
    execution_id: z.string().nullable(),
    trace_id: z.string().nullable(),
    // null while the call is not settled, or when nothing prices its model.
    cost_usd: costUsdSchema.nullable(),
    cost_estimated: z.boolean(),
    // Of the calls of its connection and model that succeeded in seven days.
    usual: z
      .object({
        call_count: countSchema,
        first_response_ms: msSchema.nullable(),
        answer_ms: msSchema.nullable(),
        // Of a call's input tokens, those read from the cache: 0 to 1.
        cache_read_share: z.number().min(0).max(1).nullable(),
      })
      .strict(),
    // The calls about it in its session or conversation, oldest first.
    near: z
      .object({
        call_count: countSchema,
        // Which of them it is, from 1.
        position: countSchema,
        items: z.array(modelCallSchema),
      })
      .strict(),
  })
  .strict();

export type ModelCallSummaryQuery = z.infer<typeof modelCallSummaryQuerySchema>;
export type ModelCallSummaryResponse = z.infer<
  typeof modelCallSummaryResponseSchema
>;
export type ModelCallConnectionsQuery = z.infer<
  typeof modelCallConnectionsQuerySchema
>;
export type ModelCallConnectionsResponse = z.infer<
  typeof modelCallConnectionsResponseSchema
>;
export type ModelCallListQuery = z.infer<typeof modelCallListQuerySchema>;
export type ModelCallListResponse = z.infer<typeof modelCallListResponseSchema>;
export type ModelCallDetailResponse = z.infer<
  typeof modelCallDetailResponseSchema
>;
export type ModelCall = z.infer<typeof modelCallSchema>;
