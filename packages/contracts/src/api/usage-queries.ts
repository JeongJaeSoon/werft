import { z } from "zod";

import { AGENT_IDS_MAX } from "../agents/agents.ts";
import { agentIdSchema, opaqueCursorSchema } from "../shared/index.ts";
import {
  USAGE_BREAKDOWN_BY_VALUES,
  USAGE_PERIOD_MAX_DAYS,
  USAGE_SERIES_TOP_MAX,
  USAGE_SERIES_UNIT_VALUES,
  USAGE_SESSIONS_LIMIT_MAX,
  USAGE_SUMMARY_SCOPE_VALUES,
  USAGE_SUMMARY_TOTALS_SCOPE_VALUES,
  USAGE_TOOL_CALL_OUTCOME_VALUES,
  USAGE_TOOL_CALLS_LIMIT_MAX,
} from "./usage.ts";

// What the usage reads are asked, apart from their answers in usage.ts: a
// reader that only parses answers does not carry these.

/** GET /v1/limits. Without `scope` it is the installation's. */
export const limitsQuerySchema = z.object({
  scope: z.enum(["installation", "me"]).default("installation"),
});

// A calendar date is that day's 00:00 UTC; a timestamp with an offset is
// moved to UTC. Either way the period is cut on UTC.
const periodBoundSchema = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .transform(
    (value) => new Date(value.length === 10 ? `${value}T00:00:00Z` : value),
  )
  // An impossible day such as 2026-02-30 is no date; PostgreSQL has no year 0.
  .pipe(z.date().min(new Date("0001-01-01T00:00:00Z")));

const usagePeriodQuerySchema = z.object({
  scope: z.enum(USAGE_SUMMARY_SCOPE_VALUES),
  since: periodBoundSchema,
  // Omitted: the moment the database reads the figures.
  until: periodBoundSchema.optional(),
});

function checkPeriod(
  query: { since: Date; until?: Date | undefined },
  ctx: z.RefinementCtx,
) {
  if (query.since < (query.until ?? new Date())) return;
  ctx.addIssue(
    query.until === undefined
      ? {
          code: "custom",
          message: "since must be in the past",
          path: ["since"],
        }
      : {
          code: "custom",
          message: "until must be after since",
          path: ["until"],
        },
  );
}

function checkScope(
  query: {
    scope: string;
    agent_id?: string | undefined;
    group_by?: string | undefined;
  },
  ctx: z.RefinementCtx,
) {
  if (query.scope === "agent") {
    if (query.agent_id === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "scope=agent needs agent_id",
        path: ["agent_id"],
      });
    }
    if (query.group_by !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "scope=agent takes no group_by",
        path: ["group_by"],
      });
    }
  }
}

/**
 * Narrows a read to the caller's workspace's agents: one agent, what agents
 * did and spent while a team managed them, or both at once. An id the
 * workspace does not have reads nothing.
 */
const usageNarrowQuerySchema = z.object({
  // teamIdSchema's own shape; importing it pulls the agents schemas along.
  team_id: z.uuid().optional(),
  agent_id: agentIdSchema.optional(),
});

export const USAGE_SUMMARY_GROUP_BY_VALUES = ["agent", "user"] as const;

/**
 * GET /v1/usage/summary. `installation` sums every owner's sessions and is
 * the installation's own key's alone; `me` sums the sessions the caller started;
 * `agent` sums the workspace's sessions started from any release of
 * `agent_id`, for the workspace's owners and that agent's managers. With the
 * other scopes `agent_id` and `team_id` narrow the sessions.
 */
export const usageSummaryQuerySchema = usagePeriodQuerySchema
  .extend(usageNarrowQuerySchema.shape)
  .extend({
    scope: z.enum(USAGE_SUMMARY_TOTALS_SCOPE_VALUES),
    group_by: z.enum(USAGE_SUMMARY_GROUP_BY_VALUES).optional(),
  })
  .superRefine((query, ctx) => {
    checkPeriod(query, ctx);
    checkScope(query, ctx);
  });

/**
 * GET /v1/usage/outcomes: the summary's scopes, period and readers, with
 * the pull requests those sessions opened. `group_by` takes `agent` only.
 */
export const usageOutcomesQuerySchema = usagePeriodQuerySchema
  .extend(usageNarrowQuerySchema.shape)
  .extend({
    scope: z.enum(USAGE_SUMMARY_TOTALS_SCOPE_VALUES),
    group_by: z.enum(["agent"]).optional(),
  })
  .superRefine((query, ctx) => {
    checkPeriod(query, ctx);
    checkScope(query, ctx);
  });

const DAY_MS = 86_400_000;

function checkBoundedPeriod(
  query: { since: Date; until?: Date | undefined },
  ctx: z.RefinementCtx,
) {
  checkPeriod(query, ctx);
  const until = query.until ?? new Date();
  if (until.getTime() - query.since.getTime() <= USAGE_PERIOD_MAX_DAYS * DAY_MS)
    return;
  ctx.addIssue({
    code: "custom",
    message: `a period spans at most ${USAGE_PERIOD_MAX_DAYS} days`,
    path: ["since"],
  });
}

/** An hour bucket reads periods up to 31 days: 744 buckets. */
export const USAGE_SERIES_HOUR_MAX_DAYS = 31;
export const USAGE_BREAKDOWN_LIMIT_MAX = 1000;

/**
 * GET /v1/usage/series: the summary's sessions, one bucket per UTC hour, day
 * or week; `auto` picks by the period: hour up to a day, day up to 31 days,
 * week past that. `agent_id` and `team_id` narrow the sessions and the
 * conversation calls. `by` splits each bucket's cost into the `top` keys of
 * the whole period and the rest; `top` without `by` is refused.
 */
export const usageSeriesQuerySchema = usagePeriodQuerySchema
  .extend(usageNarrowQuerySchema.shape)
  .extend({
    bucket: z.enum([...USAGE_SERIES_UNIT_VALUES, "auto"]).default("day"),
    by: z.enum(USAGE_BREAKDOWN_BY_VALUES).optional(),
    top: z.coerce.number().int().min(1).max(USAGE_SERIES_TOP_MAX).optional(),
  })
  .superRefine((query, ctx) => {
    checkBoundedPeriod(query, ctx);
    if (query.top !== undefined && query.by === undefined)
      ctx.addIssue({
        code: "custom",
        message: "top needs by",
        path: ["top"],
      });
    const until = query.until ?? new Date();
    if (
      query.bucket === "hour" &&
      until.getTime() - query.since.getTime() >
        USAGE_SERIES_HOUR_MAX_DAYS * DAY_MS
    )
      ctx.addIssue({
        code: "custom",
        message: `bucket=hour spans at most ${USAGE_SERIES_HOUR_MAX_DAYS} days`,
        path: ["bucket"],
      });
  });

/**
 * GET /v1/usage/breakdown: the summary's sessions grouped by model, agent,
 * the person who started them or the team that managed the agent when each
 * part was spent. `agent_id` and `team_id` narrow them and the conversation
 * calls.
 * `q` keeps the rows whose label holds it, case aside; `limit` keeps the first
 * rows of those and sums the others into `rest`. Without either, every row.
 */
export const usageBreakdownQuerySchema = usagePeriodQuerySchema
  .extend(usageNarrowQuerySchema.shape)
  .extend({
    by: z.enum(USAGE_BREAKDOWN_BY_VALUES),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(USAGE_BREAKDOWN_LIMIT_MAX)
      .optional(),
    q: z.string().trim().min(1).max(100).optional(),
  })
  .superRefine(checkBoundedPeriod);

/**
 * GET /v1/usage/people: the period, and `agent_id` for one agent's share;
 * without it, the whole workspace. `team_id` keeps the calls of the agents
 * the team manages.
 */
export const usagePeopleQuerySchema = usagePeriodQuerySchema
  .omit({ scope: true })
  .extend(usageNarrowQuerySchema.shape)
  .superRefine(checkBoundedPeriod);

/** GET /v1/usage/seat-time: the period, narrowed as the people read is. */
export const usageSeatTimeQuerySchema = usagePeriodQuerySchema
  .omit({ scope: true })
  .extend(usageNarrowQuerySchema.shape)
  .superRefine(checkBoundedPeriod);

export const USAGE_SESSIONS_LIMIT_DEFAULT = 10;

/**
 * GET /v1/usage/sessions: the sessions created in the period, narrowed as the
 * breakdown is.
 */
export const usageSessionsQuerySchema = usagePeriodQuerySchema
  .extend(usageNarrowQuerySchema.shape)
  .extend({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(USAGE_SESSIONS_LIMIT_MAX)
      .default(USAGE_SESSIONS_LIMIT_DEFAULT),
  })
  .superRefine(checkBoundedPeriod);

/**
 * GET /v1/usage/tools: the same scopes and period as the summary, the period
 * cutting on when each tool call's tool_use event was stored.
 */
export const usageToolsQuerySchema = usagePeriodQuerySchema
  .extend({ agent_id: agentIdSchema.optional() })
  .superRefine(checkPeriod);

export const USAGE_TOOL_CALLS_SORT_VALUES = ["recent", "slowest"] as const;
export const USAGE_TOOL_CALLS_LIMIT_DEFAULT = 20;
export const USAGE_TOOL_CALLS_MAX_DAYS = 366;

export const usageToolCallsParamsSchema = z.object({
  name: z.string().min(1).max(512),
});

/**
 * GET /v1/usage/tools/{name}/calls: the scopes, period and agent filter of
 * GET /v1/usage/tools, one page of that tool's calls.
 */
export const usageToolCallsQuerySchema = usagePeriodQuerySchema
  .extend({
    agent_id: agentIdSchema.optional(),
    sort: z.enum(USAGE_TOOL_CALLS_SORT_VALUES).default("recent"),
    // Omitted: every call, whatever its outcome.
    outcome: z.enum(USAGE_TOOL_CALL_OUTCOME_VALUES).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(USAGE_TOOL_CALLS_LIMIT_MAX)
      .default(USAGE_TOOL_CALLS_LIMIT_DEFAULT),
    cursor: opaqueCursorSchema.optional(),
  })
  .superRefine(checkPeriod)
  // per_day lists every date, so the period is bounded.
  .superRefine((query, ctx) => {
    const until = query.until ?? new Date();
    if (
      until.getTime() - query.since.getTime() >
      USAGE_TOOL_CALLS_MAX_DAYS * 86_400_000
    ) {
      ctx.addIssue({
        code: "custom",
        message: `the period may span at most ${USAGE_TOOL_CALLS_MAX_DAYS} days`,
        path: ["since"],
      });
    }
  });

/**
 * GET /v1/usage/achievements: the summary's scopes, period and readers.
 * `agent_id` names the agent with `scope=agent`, and narrows the sessions to
 * that agent's with `installation` or `me`. `type_id` and `category_id` narrow
 * the achievements counted, not the sessions or their cost.
 */
export const usageAchievementsQuerySchema = usagePeriodQuerySchema
  .extend({
    scope: z.enum(USAGE_SUMMARY_TOTALS_SCOPE_VALUES),
    agent_id: agentIdSchema.optional(),
    type_id: z.uuid().optional(),
    category_id: z.uuid().optional(),
  })
  .superRefine((query, ctx) => {
    checkPeriod(query, ctx);
    if (query.scope === "agent" && query.agent_id === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "scope=agent needs agent_id",
        path: ["agent_id"],
      });
    }
  });

/** GET /v1/usage/agent-costs: comma-separated agent ids, a page of the agent list at most. */
export const usageAgentCostsQuerySchema = z.object({
  ids: z
    .string()
    .min(1)
    .max(AGENT_IDS_MAX * 37)
    .transform((value) => value.split(","))
    .pipe(z.array(agentIdSchema).min(1).max(AGENT_IDS_MAX)),
});

export type UsageAgentCostsQuery = z.infer<typeof usageAgentCostsQuerySchema>;
export type UsageBreakdownQuery = z.infer<typeof usageBreakdownQuerySchema>;
export type UsagePeopleQuery = z.infer<typeof usagePeopleQuerySchema>;
export type UsageSeatTimeQuery = z.infer<typeof usageSeatTimeQuerySchema>;
export type UsageSessionsQuery = z.infer<typeof usageSessionsQuerySchema>;
export type UsageSeriesQuery = z.infer<typeof usageSeriesQuerySchema>;
export type UsageSummaryQuery = z.infer<typeof usageSummaryQuerySchema>;
export type UsageOutcomesQuery = z.infer<typeof usageOutcomesQuerySchema>;
export type UsageAchievementsQuery = z.infer<
  typeof usageAchievementsQuerySchema
>;
export type UsageToolsQuery = z.infer<typeof usageToolsQuerySchema>;
export type UsageToolCallsQuery = z.infer<typeof usageToolCallsQuerySchema>;
