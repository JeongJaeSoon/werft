import { z } from "zod";

import {
  DEFAULT_USER_LOCALE,
  userLocaleSchema,
} from "../access-control/auth.ts";
import { conversationKindSchema } from "../domain/conversation.ts";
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
  scope: z
    .enum(["me", "all"])
    .describe("Whose calls to read. The description says who reads each."),
  period: z.enum(PERIOD_VALUES).describe("How far back to read, up to now."),
});
const timeSchema = timestampSchema.transform((at) => new Date(at));
const rangeSchema = z.object({
  from: timeSchema
    .optional()
    .describe("Picks a part of the period, from this time, with `to`."),
  to: timeSchema.optional().describe("Up to and not at this time."),
});
const filterSchema = z.object({
  result: manyOf(z.enum(MODEL_CALL_RESULT_VALUES)).describe(
    "Only the calls with one of these results.",
  ),
  model: manyOf(nameSchema).describe("Only the calls of these models."),
  agent_id: manyOf(agentIdSchema).describe("Only the calls of these agents."),
  connection_id: manyOf(nameSchema).describe(
    "Only the calls over these model connections.",
  ),
  kind: manyOf(z.enum(MODEL_CALL_KIND_VALUES)).describe(
    "Only the calls made for one of these.",
  ),
  slow: z
    .stringbool()
    .optional()
    .describe("`true` keeps the calls that took ten seconds or more."),
  session_id: sessionIdSchema
    .optional()
    .describe("Only the calls of this session."),
  conversation_id: z
    .uuid()
    .optional()
    .describe("Only the calls of this conversation."),
  q: z
    .string()
    .trim()
    .min(1)
    .max(FILTER_VALUE_MAX)
    .optional()
    .describe(
      "Only the calls with this text in the name of their model, connection, agent, session or channel.",
    ),
});

/** Those that may be repeated in the query, for any of their values. */
export const MODEL_CALL_REPEATED_FILTERS = [
  "result",
  "model",
  "agent_id",
  "connection_id",
  "kind",
] as const satisfies readonly (keyof typeof filterSchema.shape)[];

const wholeRange = (
  {
    period,
    from,
    to,
  }: {
    period: ModelCallPeriodName;
    from?: Date | undefined;
    to?: Date | undefined;
  },
  ctx: z.RefinementCtx,
) => {
  if (from === undefined && to === undefined) return;
  const { buckets, seconds } = MODEL_CALL_PERIODS[period];
  if (
    from !== undefined &&
    to !== undefined &&
    from < to &&
    to.getTime() - from.getTime() <= buckets * seconds * 1_000
  ) {
    return;
  }
  ctx.addIssue({
    code: "custom",
    message: "from and to go together, from first, no longer than the period",
    path: ["from"],
  });
};

export const modelCallSummaryQuerySchema = scopeSchema
  .extend(rangeSchema.shape)
  .extend(filterSchema.shape)
  .superRefine(wholeRange);
/** GET /v1/usage/model-calls/file: what the summary counts, as CSV. */
export const modelCallFileQuerySchema = scopeSchema
  .extend(rangeSchema.shape)
  .extend(filterSchema.shape)
  .extend({
    language: userLocaleSchema
      .default(DEFAULT_USER_LOCALE)
      .describe("The language of its headings, results and kinds."),
  })
  .superRefine(wholeRange);
export const modelCallConnectionsQuerySchema = scopeSchema
  .omit({ scope: true })
  .extend(rangeSchema.shape)
  .superRefine(wholeRange);
export const modelCallBusyQuerySchema = scopeSchema.extend(filterSchema.shape);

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
    sort: z
      .enum(MODEL_CALL_SORT_VALUES)
      .default("recent")
      .describe("What the calls are listed by, the latest or largest first."),
    limit: z.coerce.number().int().min(1).max(MODEL_CALL_PAGE_MAX).default(50),
    cursor: opaqueCursorSchema.max(512).optional(),
  })
  .superRefine(wholeRange);

export const modelCallFindQuerySchema = z.object({
  number: z
    .string()
    .trim()
    .min(1)
    .max(FILTER_VALUE_MAX)
    .describe("The number, whole."),
  limit: z.coerce.number().int().min(1).max(MODEL_CALL_PAGE_MAX).default(50),
  cursor: opaqueCursorSchema.max(512).optional(),
});
export const modelCallIdParamsSchema = z.object({
  id: z.string().min(1).max(FILTER_VALUE_MAX),
});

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
    results: resultCountsSchema,
  })
  .strict();

/** GET /v1/usage/model-calls/summary: the figures, the graph and the filters. */
export const modelCallSummaryResponseSchema = z
  .object({
    period: periodSchema,
    refreshed_at: timestampSchema,
    // No call before it is told of anywhere; null with none recorded yet.
    recorded_since: timestampSchema.nullable(),
    // Every bucket of the period in order, one with no call too. A part of
    // the period, asked for with `from` and `to`, is one.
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
        agents: z.array(
          // null for an agent there is none of any more.
          choiceSchema
            .extend({ label: z.string().nullable() })
            .strict(),
        ),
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

/**
 * How a connection does, the first of these that holds:
 *
 * - `idle`: no call.
 * - `busy`: in one hour a model turned away two calls or more, over one in five.
 * - `recovered`: it did, and that model succeeded five times since.
 * - `failing`: two other failures or more, over one in ten.
 * - `slow`: half its first responses took three seconds or more.
 * - `ok`: none of these.
 */
export const MODEL_CONNECTION_STATE_VALUES = [
  "idle",
  "busy",
  "recovered",
  "failing",
  "slow",
  "ok",
] as const;
export type ModelConnectionState =
  (typeof MODEL_CONNECTION_STATE_VALUES)[number];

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
      z
        .object({
          connection_id: z.string(),
          state: z.enum(MODEL_CONNECTION_STATE_VALUES),
          // Those whose end is known, and of them those that failed.
          call_count: countSchema,
          failed_count: countSchema,
          first_response_p50_ms: msSchema.nullable(),
          // Of the whole period: its latest failure, and how often the same
          // model succeeded after it.
          last_failed_at: timestampSchema.nullable(),
          succeeded_since: countSchema,
        })
        .strict(),
    ),
  })
  .strict();

/**
 * GET /v1/usage/model-calls/busy: when a model was busy in the period, latest
 * first. Found among every call the caller may see and counted among those
 * the scope and the filters keep, `result` aside; one with no failure left
 * among them is not told of.
 */
export const modelCallBusyResponseSchema = z
  .object({
    spells: z.array(
      z
        .object({
          since: timestampSchema,
          until: timestampSchema,
          model: z.string(),
          connection_ids: z.array(z.string()).min(1),
          call_count: countSchema,
          failed_count: countSchema,
          // The other models of the same connections, meanwhile.
          other_call_count: countSchema,
          other_failed_count: countSchema,
          last_failed_at: timestampSchema,
          succeeded_since: countSchema,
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
    agent_id: agentIdSchema.nullable(),
    agent_label: z.string().nullable(),
    session_id: sessionIdSchema.nullable(),
    conversation_id: z.uuid().nullable(),
    conversation_kind: conversationKindSchema.nullable(),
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

export const MODEL_CALL_NUMBER_VALUES = [
  "call",
  "session",
  "conversation_turn",
  "attempt",
  "execution",
  "agent",
  "provider_request",
] as const;

/**
 * GET /v1/usage/model-calls/find: the calls a number names, newest first,
 * whatever the period. A number the caller may see no call of answers as one
 * there is none of.
 */
export const modelCallFindResponseSchema = z
  .object({
    // What the number is of; null when it names no call.
    found: z.enum(MODEL_CALL_NUMBER_VALUES).nullable(),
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
export type ModelCallBusyQuery = z.infer<typeof modelCallBusyQuerySchema>;
export type ModelCallBusyResponse = z.infer<typeof modelCallBusyResponseSchema>;
export type ModelCallFindQuery = z.infer<typeof modelCallFindQuerySchema>;
export type ModelCallFindResponse = z.infer<typeof modelCallFindResponseSchema>;
export type ModelCallDurationResponse = z.infer<
  typeof modelCallDurationResponseSchema
>;
export type ModelCallListQuery = z.infer<typeof modelCallListQuerySchema>;
export type ModelCallListResponse = z.infer<typeof modelCallListResponseSchema>;
export type ModelCallDetailResponse = z.infer<
  typeof modelCallDetailResponseSchema
>;
export type ModelCall = z.infer<typeof modelCallSchema>;
