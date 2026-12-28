import { z } from "zod";

import {
  DEFAULT_USER_LOCALE,
  userLocaleSchema,
} from "../access-control/auth.ts";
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

// Apart from the answers in model-calls.ts, so whoever reads only those, as
// core's schemas entry does, does not carry what is asked.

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

/** The most values one filter takes. */
const FILTER_VALUES_MAX = 50;
const FILTER_VALUE_MAX = 200;

// Repeated in the query: a model's or a connection's own name may hold a comma.
const manyOf = <Value extends z.ZodType>(value: Value) =>
  z.array(value).min(1).max(FILTER_VALUES_MAX).optional();
// PostgreSQL refuses a NUL in a text, so no call's name or number has one.
const storableSchema = z
  .string()
  .refine((text) => !text.includes("\u0000"), "must not contain NUL");
const nameSchema = storableSchema.min(1).max(FILTER_VALUE_MAX);
const askedSchema = storableSchema.trim().min(1).max(FILTER_VALUE_MAX);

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
// PostgreSQL reads no year 0000, nor the 10000 that the end of 9999 rounds
// up to.
const timeSchema = timestampSchema
  .refine(
    (at) => !at.startsWith("0000-") && !at.startsWith("9999-"),
    "must be of a year from 0001 to 9998",
  )
  .transform((at) => new Date(at));
const rangeSchema = z.object({
  from: timeSchema
    .optional()
    .describe(
      "Picks a part of the period, from this time, with `to`. Either may be older than the period. When calls between the two were moved to file storage, they are at most 24 hours apart, except in the list by `recent` and in the CSV file.",
    ),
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
  q: askedSchema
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
  // A time that was refused is not yet a Date here.
  if (ctx.issues.length > 0) return;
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
    message: `from and to go together, from first, at most ${period} apart`,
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

const daySchema = z.object({
  from: timeSchema
    .optional()
    .describe(
      "Looks only from this time, with `to`, at most 24 hours later. A call moved to file storage that has no cost is found only with the two.",
    ),
  to: rangeSchema.shape.to,
});
const wholeDay = (
  { from, to }: { from?: Date | undefined; to?: Date | undefined },
  ctx: z.RefinementCtx,
) => wholeRange({ period: "24h", from, to }, ctx);

export const modelCallFindQuerySchema = z
  .object({
    number: askedSchema.describe("The number, whole."),
    limit: z.coerce.number().int().min(1).max(MODEL_CALL_PAGE_MAX).default(50),
    cursor: opaqueCursorSchema.max(512).optional(),
  })
  .extend(daySchema.shape)
  .superRefine(wholeDay);
export const modelCallIdParamsSchema = z.object({
  id: nameSchema,
});
/** GET /v1/usage/model-calls/{id}: the day of a call its number does not tell. */
export const modelCallDetailQuerySchema = daySchema.superRefine(wholeDay);

export type ModelCallSummaryQuery = z.infer<typeof modelCallSummaryQuerySchema>;
export type ModelCallConnectionsQuery = z.infer<
  typeof modelCallConnectionsQuerySchema
>;
export type ModelCallBusyQuery = z.infer<typeof modelCallBusyQuerySchema>;
export type ModelCallListQuery = z.infer<typeof modelCallListQuerySchema>;
export type ModelCallFindQuery = z.infer<typeof modelCallFindQuerySchema>;
export type ModelCallDetailQuery = z.infer<typeof modelCallDetailQuerySchema>;
