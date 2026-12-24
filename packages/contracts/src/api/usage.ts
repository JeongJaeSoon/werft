import { z } from "zod";

import { AGENT_IDS_MAX } from "../agents/agents.ts";
import { securityLevelSchema } from "../agents/isolation.ts";
import { costUsdSchema } from "../domain/cost.ts";
import {
  agentIdSchema,
  opaqueCursorSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import {
  achievementEvidenceKindSchema,
  achievementReviewStateSchema,
  achievementRuleJudgeSchema,
} from "./achievements.ts";
import { pullRequestFileChangesSchema } from "./session-outcome.ts";

const countSchema = z.number().int().nonnegative();

/**
 * Calls nothing prices: neither price table nor the LiteLLM snapshot names
 * the model the request asked for or the one that answered, or a table
 * names it and the call is outside its entry (a prompt past its rates).
 * Such a call has no amount: no cost beside these figures holds any part of
 * it, and no cost limit counts it, so a metered session calls no further
 * model once one is marked. `token_count` is their tokens.
 */
const unknownPriceFiguresSchema = z
  .object({
    call_count: countSchema,
    token_count: countSchema,
  })
  .strict();

/**
 * Calls charged nothing because the operator set their model to cost
 * nothing (a connection that declared `billing: none`): their tokens are
 * real use the cost does not show. A model with no list price on the
 * operator's own network is not one of them. The calls are the same
 * sessions' calls `token_count` and `unknown_price` count, so this never
 * exceeds `token_count`; conversation calls are left out, as there.
 * `models` is per model the request named, most tokens first. Absent from
 * an older server.
 */
const adminZeroedFiguresSchema = z
  .object({
    call_count: countSchema,
    token_count: countSchema,
    models: z.array(
      z
        .object({
          model: z.string(),
          call_count: countSchema,
          token_count: countSchema,
        })
        .strict(),
    ),
  })
  .strict();

/**
 * What the storage limit counts today. A reader must not assume
 * events, checkpoints or worker disks are inside `used_bytes`.
 */
export const STORAGE_ACCOUNTED_CONTENT_VALUES = ["input_messages"] as const;

/**
 * Where the execution slot count came from: the operator's own number, the
 * built-in one, or the server's size.
 */
export const EXECUTION_SEATS_BASIS_VALUES = [
  "configured",
  "default",
  "computed",
] as const;
export type ExecutionSeatsBasis = (typeof EXECUTION_SEATS_BASIS_VALUES)[number];

/**
 * GET /v1/limits: the limits the installation runs under and how
 * much of the installation-wide ones is in use. Every figure under `usage`
 * is summed across all owners, so none of them compares against a
 * per-session limit.
 */
export const installationLimitsResponseSchema = z
  .object({
    scope: z.literal("installation"),
    refreshed_at: timestampSchema,
    limits: z
      .object({
        execution_slot_limit: countSchema,
        // Absent from an older server.
        execution_seats_basis: z.enum(EXECUTION_SEATS_BASIS_VALUES).optional(),
        storage_limit_bytes: countSchema,
        max_turn_seconds: countSchema,
        session_cost_limit_usd: costUsdSchema,
        // null when the installation sets no token limit.
        session_token_limit: countSchema.nullable(),
        provider_max_retries: countSchema,
      })
      .strict(),
    usage: z
      .object({
        // Launches holding a slot, reservations and workers still being
        // removed included: the count the scheduler compares to the limit.
        execution_slots_used: countSchema,
        // Sessions waiting in the scheduler's line for a slot, and of them
        // the ones that gave a slot back with work still queued (a turn's
        // end while another owner waited). Absent from an older server.
        sessions_in_line: countSchema.optional(),
        sessions_waiting_after_slot_return: countSchema.optional(),
        queued_input_count: countSchema,
        // Slack mentions and DMs still waiting for a runtime two minutes
        // after they came in, each thread told its answer runs late, and
        // when the oldest came in (null with none). Absent from an older
        // server.
        mentions_waiting: z
          .object({
            count: countSchema,
            oldest_received_at: timestampSchema.nullable(),
          })
          .strict()
          .optional(),
        storage: z
          .object({
            used_bytes: countSchema,
            accounted_content: z.array(
              z.enum(STORAGE_ACCOUNTED_CONTENT_VALUES),
            ),
            // When the counter last moved; `refreshed_at` is when it was read.
            updated_at: timestampSchema.nullable(),
          })
          .strict(),
        // Session outputs kept in the object store, apart from `storage`:
        // shown, never enforced. An object a later checkpoint inherits is
        // counted once; one too large to upload is not counted.
        outputs: z
          .object({
            used_bytes: countSchema,
            // When the figure last moved; null while nothing was recorded.
            updated_at: timestampSchema.nullable(),
            // false while a checkpoint from before outputs were recorded may
            // still have objects stored: they are missing from `used_bytes`.
            complete: z.boolean(),
          })
          .strict(),
        // Session events moved to the object store once their sessions went
        // idle, as stored, compressed; shown, never enforced.
        archived_events: z
          .object({
            used_bytes: countSchema,
            // When the last chunk was archived; null while none was.
            updated_at: timestampSchema.nullable(),
          })
          .strict(),
        // Every owner's sessions not cleaned up, by the status their lists
        // show. The live three are counted to the end. Each of the rest is
        // counted at this read while it is at most 1,000, and past that is
        // the count the scheduler took in its last minute; null while that
        // count is still at most 1,000 or not taken: more than 1,000. Absent
        // from an older server.
        sessions: z
          .object({
            queued: countSchema,
            running: countSchema,
            needs_input: countSchema,
            idle: countSchema.nullable(),
            failed: countSchema.nullable(),
            stopped: countSchema.nullable(),
            total: countSchema.nullable(),
          })
          .strict()
          .optional(),
      })
      .strict(),
  })
  .strict();

/**
 * GET /v1/limits?scope=me: the per-session limits every signed-in member
 * runs under. Installation settings, so nobody else's figures; no `usage`.
 */
export const memberLimitsResponseSchema = z
  .object({
    scope: z.literal("me"),
    refreshed_at: timestampSchema,
    limits: z
      .object({
        max_turn_seconds: countSchema,
        session_cost_limit_usd: costUsdSchema,
        session_token_limit: countSchema.nullable(),
      })
      .strict(),
  })
  .strict();

export const limitsResponseSchema = z.discriminatedUnion("scope", [
  installationLimitsResponseSchema,
  memberLimitsResponseSchema,
]);

/** GET /v1/limits. Without `scope` it is the installation's. */
export const limitsQuerySchema = z.object({
  scope: z.enum(["installation", "me"]).default("installation"),
});

/**
 * GET /v1/sessions/{id}/usage. The cost is an estimate, never a
 * bill: every Messages call the egress proxy saw, the engine's and a tool's
 * alike, priced by the platform's tables, then the LiteLLM snapshot. It is
 * the cost of the calls whose price is known: a call on a model neither
 * prices adds nothing to it, and `unknown_price` counts those calls apart.
 * A session from before
 * that also carries the engine's own turn totals up to then. `complete` is
 * about turn reports only: false while a turn is running or when a turn
 * ended without reporting a cost, in which case the true total is unknown.
 */
export const sessionUsageResponseSchema = z
  .object({
    session_id: sessionIdSchema,
    period: z.literal("session_lifetime"),
    refreshed_at: timestampSchema,
    cost: z
      .object({
        amount_usd: costUsdSchema,
        // `unmetered`: the session's connection declared it is not billed per
        // token, so its calls cost nothing and the cost limit never stops it.
        kind: z.enum(["estimated", "unmetered"]),
        source: z.literal("provider_usage"),
        completeness_scope: z.literal("turn_reports"),
        complete: z.boolean(),
        reported_turn_count: countSchema,
        unreported_turn_count: countSchema,
        open_turn_count: countSchema,
        // Calls counted from an estimate rather than from what their answer
        // said: a stream cut short, or a call of an ended attempt settled
        // with no usage report.
        estimated_call_count: countSchema,
      })
      .strict(),
    // null for an unmetered session: the cost limit does not apply to it.
    cost_limit_usd: costUsdSchema.nullable(),
    // Every token of the same calls the cost counts, whatever they cost.
    token_count: countSchema,
    token_limit: countSchema.nullable(),
    unknown_price: unknownPriceFiguresSchema,
    admin_zeroed: adminZeroedFiguresSchema.optional(),
    // The cost limit or the token limit reached.
    budget_exceeded: z.boolean(),
    queued_input_count: countSchema,
    // The conversation turn (a Slack mention or DM) that opened the session:
    // its calls' cost, apart from `cost`; `complete` is false while one of
    // them is not settled. null when no turn opened it.
    opening_turn: z
      .object({ cost_usd: costUsdSchema, complete: z.boolean() })
      .strict()
      .nullable(),
  })
  .strict();

export const USAGE_SUMMARY_SCOPE_VALUES = ["installation", "me"] as const;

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
 * Narrows a read to the caller's workspace's agents: one agent, the agents a
 * team manages now, or both at once. An id the workspace does not have reads
 * nothing.
 */
const usageNarrowQuerySchema = z.object({
  // teamIdSchema's own shape; importing it pulls the agents schemas along.
  team_id: z.uuid().optional(),
  agent_id: agentIdSchema.optional(),
});

export const USAGE_SUMMARY_GROUP_BY_VALUES = ["agent", "user"] as const;

/** The summary's scopes: the period scopes and one agent's sessions. */
export const USAGE_SUMMARY_TOTALS_SCOPE_VALUES = [
  ...USAGE_SUMMARY_SCOPE_VALUES,
  "agent",
] as const;

/**
 * GET /v1/usage/summary. `installation` sums every owner's sessions and is
 * the installation owner's alone; `me` sums the sessions the caller started;
 * `agent` sums the workspace's sessions started from any release of
 * `agent_id`, for the workspace's admins and that agent's admins. With the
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

// On a row by agent: every agent GET /v1/sessions does not name to the
// caller, summed, its id and name null. Absent on any other row.
const agentHiddenSchema = z.literal(true).optional();

const DAY_MS = 86_400_000;
/**
 * The longest period a series or breakdown answers, a leap year of day
 * buckets: each reads every session of the period.
 */
export const USAGE_PERIOD_MAX_DAYS = 366;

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

export const USAGE_SERIES_UNIT_VALUES = ["hour", "day", "week"] as const;
export type UsageSeriesUnit = (typeof USAGE_SERIES_UNIT_VALUES)[number];
/** An hour bucket reads periods up to 31 days: 744 buckets. */
export const USAGE_SERIES_HOUR_MAX_DAYS = 31;

export const USAGE_BREAKDOWN_BY_VALUES = [
  "model",
  "agent",
  "user",
  "team",
] as const;
export const USAGE_BREAKDOWN_LIMIT_MAX = 1000;
export const USAGE_SERIES_TOP_DEFAULT = 4;
export const USAGE_SERIES_TOP_MAX = 10;
// What a series top key is: `none` the null key (no agent, no person, no
// team, or by model the cost from before proxy metering), `deleted` an
// agent deleted since, `hidden` every agent the caller is not named, summed
// (its key and label null too), `key` any other.
export const USAGE_SERIES_TOP_KIND_VALUES = [
  "key",
  "none",
  "deleted",
  "hidden",
] as const;
export type UsageSeriesTopKind = (typeof USAGE_SERIES_TOP_KIND_VALUES)[number];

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
 * the person who started them or the agent's managing team now. `agent_id`
 * and `team_id` narrow them and the conversation calls. `q` keeps the rows
 * whose label holds it, case aside; `limit` keeps the first rows of those
 * and sums the others into `rest`. Without either, every row.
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

const usagePeopleFiguresSchema = z
  .object({
    call_count: countSchema,
    cost_usd: costUsdSchema,
    // false while one of the calls is reserved, in flight or resolved
    // without a report.
    cost_complete: z.boolean(),
  })
  .strict();

/**
 * The conversation calls a person started (root `user` or `key`), one row
 * per person, largest cost first: the breakdown's `person_usd` of the same
 * reach, split. Created in the period, counted as the breakdown counts them.
 * `user_id` is the requester; null for a key no person made. `label` is
 * the person's display name. Metadata only: no place, message or reply.
 */
export const usagePeopleResponseSchema = z
  .object({
    period: z
      .object({ since: timestampSchema, until: timestampSchema })
      .strict(),
    refreshed_at: timestampSchema,
    agent_id: agentIdSchema.nullable(),
    people: z.array(
      usagePeopleFiguresSchema
        .extend({
          user_id: userIdSchema.nullable(),
          label: z.string().nullable(),
        })
        .strict(),
    ),
    totals: usagePeopleFiguresSchema,
  })
  .strict();

/** GET /v1/usage/seat-time: the period, narrowed as the people read is. */
export const usageSeatTimeQuerySchema = usagePeriodQuerySchema
  .omit({ scope: true })
  .extend(usageNarrowQuerySchema.shape)
  .superRefine(checkBoundedPeriod);

/**
 * How long the workspace's workers held an execution seat in the period, one
 * row per managing team and isolation level, most time first. One seat held
 * for an hour is 3,600 seconds. A seat taken before the period or still held
 * at its end counts only its part inside. The launches of a cleaned-up
 * session are gone, so a period longer than the cleanup keeps reads low.
 */
export const usageSeatTimeResponseSchema = z
  .object({
    period: z
      .object({ since: timestampSchema, until: timestampSchema })
      .strict(),
    refreshed_at: timestampSchema,
    rows: z.array(
      z
        .object({
          // Null for the sessions of no agent.
          team: z
            .object({ id: z.uuid(), name: z.string() })
            .strict()
            .nullable(),
          isolation_level: securityLevelSchema,
          // The agents whose sessions held these seats.
          agent_count: countSchema,
          seat_seconds: countSchema,
        })
        .strict(),
    ),
  })
  .strict();

/** The most sessions one GET /v1/usage/sessions response lists. */
export const USAGE_SESSIONS_LIMIT_MAX = 50;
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
 * The sessions of the period that cost the most, largest cost first. Only
 * sessions the caller may read, and whose cost they may read, are listed. The
 * others still count in the period's totals.
 */
export const usageSessionsResponseSchema = z
  .object({
    period: z
      .object({ since: timestampSchema, until: timestampSchema })
      .strict(),
    refreshed_at: timestampSchema,
    sessions: z
      .array(
        z
          .object({
            session_id: sessionIdSchema,
            // Null for a session with no title, or whose title was withheld.
            title: z.string().nullable(),
            agent: z
              .object({ id: agentIdSchema, name: z.string() })
              .strict()
              .nullable(),
            // True when it has an agent GET /v1/sessions does not name to the
            // caller either; `agent` is then null.
            agent_hidden: z.boolean(),
            // Null when no person started it, as a routine's run.
            created_by: z
              .object({ user_id: userIdSchema, display_name: z.string() })
              .strict()
              .nullable(),
            created_at: timestampSchema,
            cost_usd: costUsdSchema,
            // False while a turn has no reported cost, or when a call used a
            // model with no price: the session then cost more than cost_usd.
            cost_complete: z.boolean(),
            token_count: countSchema,
            run_seconds: countSchema,
          })
          .strict(),
      )
      .max(USAGE_SESSIONS_LIMIT_MAX),
  })
  .strict();

/**
 * GET /v1/usage/tools: the same scopes and period as the summary, the period
 * cutting on when each tool call's tool_use event was stored.
 */
export const usageToolsQuerySchema = usagePeriodQuerySchema
  .extend({ agent_id: agentIdSchema.optional() })
  .superRefine(checkPeriod);

/** The most tool names one GET /v1/usage/tools response lists. */
export const USAGE_TOOLS_LIMIT = 200;

export const USAGE_TOOL_FINDING_KIND_VALUES = [
  "most_time",
  "fails_often",
  "slowest",
] as const;

const usageToolFiguresShape = {
  calls: countSchema,
  failed: countSchema,
  total_ms: countSchema,
  median_ms: countSchema,
  max_ms: countSchema,
};

/**
 * Calls per tool name, the most-called first. A call is timed from its
 * tool_use to its paired tool_result; one without a result yet, or with
 * either time missing, counts in `calls` but in no `_ms` figure. `failed`
 * counts results with `is_error: true` only. Findings are chosen among every
 * tool called in the period, so one may name a tool `tools` does not list;
 * its `figures` are that tool's, as a row of `tools` would give them. A
 * server older than `figures` sends none and names only tools it lists.
 * `per_day` sums every tool called, listed or not, per UTC date the period
 * touches, zeros included; it is left out when the period spans more than
 * USAGE_PERIOD_MAX_DAYS days, and a server older than it sends none.
 */
export const usageToolsResponseSchema = z
  .object({
    tools: z
      .array(
        z
          .object({
            name: z.string().min(1),
            ...usageToolFiguresShape,
            // From an MCP server, as its tools were listed at session start;
            // built-in tools have none.
            description: z.string().min(1).nullable(),
          })
          .strict(),
      )
      .max(USAGE_TOOLS_LIMIT),
    findings: z.array(
      z
        .object({
          kind: z.enum(USAGE_TOOL_FINDING_KIND_VALUES),
          name: z.string().min(1),
          figures: z.object(usageToolFiguresShape).strict().optional(),
        })
        .strict(),
    ),
    per_day: z
      .array(
        z
          .object({
            date: z.iso.date(),
            calls: countSchema,
            failed: countSchema,
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export const USAGE_TOOL_CALLS_SORT_VALUES = ["recent", "slowest"] as const;
export const USAGE_TOOL_CALLS_LIMIT_DEFAULT = 20;
export const USAGE_TOOL_CALLS_LIMIT_MAX = 100;
export const USAGE_TOOL_CALLS_MAX_DAYS = 366;
export const USAGE_TOOL_CALL_OUTCOME_VALUES = [
  "ok",
  "failed",
  "unknown",
] as const;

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
 * `calls` are those of the sessions the caller may read; `per_day` counts
 * every session's, on every UTC date the period touches, zeros included, and
 * is the same whatever `outcome` asks for.
 * `title` is null for an untitled session, `agent` for one made without one
 * or, with `agent_hidden`, by one not named to the caller.
 */
export const usageToolCallsResponseSchema = z
  .object({
    calls: z
      .array(
        z
          .object({
            session_id: sessionIdSchema,
            title: z.string().nullable(),
            agent: z.string().nullable(),
            agent_hidden: agentHiddenSchema,
            occurred_at: timestampSchema,
            duration_ms: countSchema.nullable(),
            outcome: z.enum(USAGE_TOOL_CALL_OUTCOME_VALUES),
          })
          .strict(),
      )
      .max(USAGE_TOOL_CALLS_LIMIT_MAX),
    next_cursor: opaqueCursorSchema.nullable(),
    per_day: z.array(
      z.object({ date: z.iso.date(), calls: countSchema }).strict(),
    ),
  })
  .strict();

/**
 * The sessions' `cost_usd` by who started each session: `person_usd` a
 * person or an API key, `agent_usd` neither (a routine, a Slack bot, the
 * agent on its own). The two add up to `cost_usd`. Optional for readers of
 * an API from before it.
 */
const sessionByRequesterSchema = z
  .object({ person_usd: costUsdSchema, agent_usd: costUsdSchema })
  .strict();

/**
 * A session counts in the period it was created in, so `cost_usd` is the sum
 * of `GET /v1/sessions/{id}/usage` `cost.amount_usd` over the same sessions
 * and `cost_complete` is false when any of them is. It is the cost of the
 * calls whose price is known; `unknown_price` counts the sessions' calls no
 * price is known for, which are not in it.
 */
export const usageSummaryResponseSchema = z
  .object({
    scope: z.enum(USAGE_SUMMARY_TOTALS_SCOPE_VALUES),
    // Half-open: since <= created_at < until.
    period: z
      .object({ since: timestampSchema, until: timestampSchema })
      .strict(),
    refreshed_at: timestampSchema,
    session_count: countSchema,
    cost_usd: costUsdSchema,
    cost_complete: z.boolean(),
    session_by_requester: sessionByRequesterSchema.optional(),
    token_count: countSchema,
    unknown_price: unknownPriceFiguresSchema,
    admin_zeroed: adminZeroedFiguresSchema.optional(),
    // Wall-clock time turns ran: an open turn counts up to `refreshed_at`.
    run_seconds: countSchema,
    basis: z
      .object({
        sessions: z.literal("created_in_period"),
        cost: z.literal("provider_usage_estimate"),
        run_time: z.literal("turn_wall_clock"),
      })
      .strict(),
    /**
     * Only with `group_by`: the same sessions, each under its agent, or the
     * user holding it, largest cost first. The
     * groups' `session_count`, `cost_usd` and `run_seconds` add up to the
     * totals above, and `cost_complete` above is false when any group's is.
     * `id` is null for the sessions without an agent or a user (a key's
     * own). `name` is the agent's name or the user's display name (never an
     * email); null where the caller may not see that user.
     */
    groups: z
      .array(
        z
          .object({
            id: z.string().nullable(),
            name: z.string().nullable(),
            agent_hidden: agentHiddenSchema,
            session_count: countSchema,
            run_seconds: countSchema,
            cost_usd: costUsdSchema,
            cost_complete: z.boolean(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

/**
 * The outcome figures of a set of sessions: each session's cost once, however
 * many pull requests it opened. A state is as of each outcome's last check.
 */
const usageOutcomeFiguresSchema = z.object({
  session_count: countSchema,
  cost_usd: costUsdSchema,
  cost_complete: z.boolean(),
  token_count: countSchema,
  sessions_with_pr: countSchema,
  sessions_with_merged_pr: countSchema,
  pr_count: countSchema,
  merged_pr_count: countSchema,
  closed_pr_count: countSchema,
  // The files of the merged pull requests whose files were read at the merge,
  // recorded_pr_count of merged_pr_count, by what the merge did to each; the
  // rest were merged before this was recorded or not listed whole. Optional,
  // so an answer from a server older than the field parses.
  merged_pr_file_changes: pullRequestFileChangesSchema
    .extend({ recorded_pr_count: countSchema })
    .optional(),
  // Only the sessions with a merged pull request.
  cost_of_merged_sessions_usd: costUsdSchema,
  // Every session's cost plus conversation_cost_usd, over merged_pr_count;
  // null with none merged.
  cost_per_merged_pr_usd: costUsdSchema.nullable(),
  // The calls of the conversation turns that opened these sessions, each
  // turn once, apart from cost_usd; false while one of them is not settled.
  conversation_cost_usd: costUsdSchema,
  conversation_cost_complete: z.boolean(),
});

export const usageOutcomesResponseSchema = usageOutcomeFiguresSchema
  .extend({
    scope: z.enum(USAGE_SUMMARY_TOTALS_SCOPE_VALUES),
    // Half-open: since <= created_at < until.
    period: z
      .object({ since: timestampSchema, until: timestampSchema })
      .strict(),
    refreshed_at: timestampSchema,
    /**
     * Only with `group_by=agent`: the same sessions, each under its agent,
     * largest cost first; `id` and `name` are null for the sessions without
     * one. The groups add up to the totals above.
     */
    groups: z
      .array(
        usageOutcomeFiguresSchema
          .extend({
            id: z.string().nullable(),
            name: z.string().nullable(),
            agent_hidden: agentHiddenSchema,
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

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

/** The most achievements `recent` lists, the newest first. */
export const USAGE_RECENT_ACHIEVEMENTS_LIMIT = 20;

// `achievement_count` counts `auto` and `confirmed`; superseded rows count
// nowhere.
const achievementCountsSchema = {
  achievement_count: countSchema,
  needs_review_count: countSchema,
};

/**
 * Each session's cost once, however many achievements it has. The judge's
 * cost is apart from the sessions' and is not narrowed by type or category:
 * one judgment covers every rule of its session. `cost_per_achievement_usd`
 * is every session's cost, those without an achievement included, over
 * `achievement_count`; null with none.
 */
export const usageAchievementsResponseSchema = z
  .object({
    scope: z.enum(USAGE_SUMMARY_TOTALS_SCOPE_VALUES),
    // Half-open: since <= created_at < until.
    period: z
      .object({ since: timestampSchema, until: timestampSchema })
      .strict(),
    refreshed_at: timestampSchema,
    session_count: countSchema,
    sessions_with_achievement_count: countSchema,
    cost_usd: costUsdSchema,
    cost_complete: z.boolean(),
    ...achievementCountsSchema,
    rejected_count: countSchema,
    // Judgments that called the judge, and its calls.
    judgment_count: countSchema,
    judge_calls: countSchema,
    judge_cost_usd: costUsdSchema,
    // Judge calls whose usage never came back, counted from an estimate.
    // Absent from an older server.
    judge_estimated_call_count: countSchema.optional(),
    cost_per_achievement_usd: costUsdSchema.nullable(),
    // Rows with an achievement counted or waiting for review; a category or
    // type under its current name.
    by_category: z.array(
      z
        .object({ id: z.uuid(), name: z.string(), ...achievementCountsSchema })
        .strict(),
    ),
    by_type: z.array(
      z
        .object({
          id: z.uuid(),
          key: z.string(),
          name: z.string(),
          ...achievementCountsSchema,
        })
        .strict(),
    ),
    // One row per rule family, as its latest version (`id`, `version`,
    // title, category, type) with every version's achievements, in its
    // category's order.
    by_rule: z.array(
      z
        .object({
          id: z.uuid(),
          family_id: z.uuid(),
          version: z.number().int().positive(),
          title: z.string(),
          category_id: z.uuid(),
          category_name: z.string(),
          type_id: z.uuid(),
          type_key: z.string(),
          ...achievementCountsSchema,
        })
        .strict(),
    ),
    // Every agent with a session in the period; `id` and `name` are null for
    // the sessions without one and on the `agent_hidden` row.
    by_agent: z.array(
      z
        .object({
          id: agentIdSchema.nullable(),
          name: z.string().nullable(),
          agent_hidden: agentHiddenSchema,
          session_count: countSchema,
          cost_usd: costUsdSchema,
          achievement_count: countSchema,
          cost_per_achievement_usd: costUsdSchema.nullable(),
        })
        .strict(),
    ),
    // The totals above hold every session's achievements and cost; the rows
    // are those of the sessions the caller may read. `session_cost_usd` is
    // the session's cost; `session_achievement_count` its achievements in
    // force (`auto` and `confirmed`) under the same filters.
    recent: z
      .array(
        z
          .object({
            id: z.uuid(),
            created_at: timestampSchema,
            rule_id: z.uuid(),
            rule_title: z.string(),
            evidence_kind: achievementEvidenceKindSchema,
            judge: achievementRuleJudgeSchema,
            review_state: achievementReviewStateSchema,
            type_key: z.string(),
            type_name: z.string(),
            agent_id: agentIdSchema.nullable(),
            agent_name: z.string().nullable(),
            agent_hidden: agentHiddenSchema,
            session_cost_usd: costUsdSchema,
            session_achievement_count: countSchema,
            // A pull request row's merge, as its outcome recorded it; null
            // for any other row.
            file_changes: pullRequestFileChangesSchema.nullable().optional(),
            // Always false: a web app from before reads it.
            hidden: z.literal(false),
            session_id: sessionIdSchema,
            session_title: z.string().nullable(),
            title: z.string(),
            link: z.string(),
          })
          .strict(),
      )
      .max(USAGE_RECENT_ACHIEVEMENTS_LIMIT),
  })
  .strict();

/**
 * Every UTC hour, day or week the period touches, oldest first, empty ones
 * included. Each bucket adds up the sessions created in it exactly as the
 * summary does, so the buckets of one response sum to the summary of the
 * same period. `run_seconds` is the floor of the running total minus the one
 * before, so whole seconds are never lost to rounding each bucket.
 */
export const usageSeriesResponseSchema = z
  .object({
    // Half-open: since <= created_at < until.
    period: z
      .object({ since: timestampSchema, until: timestampSchema })
      .strict(),
    refreshed_at: timestampSchema,
    // The unit read; an older API leaves it out and reads days.
    bucket: z.enum(USAGE_SERIES_UNIT_VALUES).optional(),
    // Only with `by`: the keys of largest sessions' plus conversation cost
    // over the whole period, largest first, then by key with the null key
    // last, as the breakdown names them. The null key is one of them and
    // `kind` tells it from the others, and a deleted agent too. Each
    // bucket's `top` holds the same keys in this order, so a key keeps its
    // place from the first bucket to the last.
    by: z.enum(USAGE_BREAKDOWN_BY_VALUES).optional(),
    top: z
      .array(
        z
          .object({
            key: z.string().nullable(),
            label: z.string().nullable(),
            kind: z.enum(USAGE_SERIES_TOP_KIND_VALUES),
            cost_usd: costUsdSchema,
          })
          .strict(),
      )
      .max(USAGE_SERIES_TOP_MAX)
      .optional(),
    // Of the whole period, not of a bucket: the calls on a model nothing
    // prices, which the buckets' cost leaves out.
    unknown_price: unknownPriceFiguresSchema,
    buckets: z.array(
      z
        .object({
          // The bucket's first UTC day.
          date: z.iso.date(),
          // Cut to the period: weeks end at its until, so the first may be
          // shorter. `days` is the UTC days the bucket touches.
          since: timestampSchema.optional(),
          until: timestampSchema.optional(),
          days: z.number().int().min(1).max(7).optional(),
          session_count: countSchema,
          cost_usd: costUsdSchema,
          // true for a bucket without sessions.
          cost_complete: z.boolean(),
          token_count: countSchema,
          run_seconds: countSchema,
          // The conversation calls created in the bucket, apart from the
          // sessions' cost above; its whole spend is the two together.
          conversation_cost_usd: costUsdSchema,
          // false while one of those calls is reserved, in flight, timed out
          // or resolved without a report; a report that came after its call
          // was resolved is added as its adjustment.
          conversation_cost_complete: z.boolean(),
          // Only with `by`: the period's top keys' share of `cost_usd` plus
          // `conversation_cost_usd`, and the rest: the sum of every other
          // key's, so the top and the rest add up to the two. By model a
          // session's cost counts under each model its metered calls used,
          // and they add up only as far as that record matches the sessions.
          top: z
            .array(
              z
                .object({ key: z.string().nullable(), cost_usd: costUsdSchema })
                .strict(),
            )
            .max(USAGE_SERIES_TOP_MAX)
            .optional(),
          rest_cost_usd: costUsdSchema.optional(),
        })
        .strict(),
    ),
  })
  .strict();

/**
 * An agent's conversation calls (a Slack mention or DM, not a session)
 * created in the period, as each call settled: M1's judgment, an M2
 * conversation turn's calls, a channel summary's, and `other` for a call
 * from before the class was recorded, under `by_class`, whose four add up
 * to `cost_usd`. A call
 * reserved, in flight (its end unknown included) or resolved without a
 * report adds 0 and makes `cost_complete` false, as an open or unreported
 * turn does to a session; a released call never ran and adds nothing.
 * `call_count` counts every call but the released ones.
 */
export const usageConversationCostSchema = z
  .object({
    call_count: countSchema,
    cost_usd: costUsdSchema,
    cost_complete: z.boolean(),
    by_class: z
      .object({
        judgment_usd: costUsdSchema,
        turn_usd: costUsdSchema,
        summary_usd: costUsdSchema,
        other_usd: costUsdSchema,
      })
      .strict(),
    // Who started each call's chain (INITIATOR_ROOT_KINDS): `person_usd` a
    // person or a key one made, `agent_usd` nobody or an allowed Slack bot.
    // The two add up to `cost_usd`.
    by_requester: z
      .object({
        person_usd: costUsdSchema,
        agent_usd: costUsdSchema,
      })
      .strict(),
  })
  .strict();

const usageBreakdownFiguresSchema = z
  .object({
    session_count: countSchema,
    input_tokens: countSchema,
    output_tokens: countSchema,
    cache_read_input_tokens: countSchema,
    // The 1-hour cache writes are part of it, not a fifth column.
    cache_creation_input_tokens: countSchema,
    // That part: the 5-minute writes are the rest. Optional for readers of
    // an API from before it.
    cache_creation_1h_input_tokens: countSchema.optional(),
    // The four columns' sum, the summary's `token_count` for the totals.
    token_count: countSchema,
    cost_usd: costUsdSchema,
    // The calls among these no price is known for; their tokens are in the
    // columns above, their cost in no `cost_usd`. Optional for readers of an
    // API from before it.
    unknown_price: unknownPriceFiguresSchema.optional(),
  })
  .strict();

/**
 * The summary's sessions grouped, largest cost first. `by=agent`: each
 * session counts once, under its agent, so the rows add up to the totals in
 * every column. `by=model`: a session counts under every model it called, so
 * the rows' `session_count` may add up to more than the totals'; a session's
 * cost no metered call explains (sessions from before proxy metering) is the
 * row whose `key` is null. `key` and `label` are null on the row for sessions
 * without an agent or with that unexplained cost, and on the one row that sums
 * the agents not named to the caller (`agent_hidden`). `totals` is the summary
 * of the same period: `session_count`, `token_count` and `cost_usd` equal it.
 * `by=user` and `by=team` count each session once as `by=agent` does.
 * Not with `by=model`: each row and the totals carry `conversation`, the
 * key's conversation calls apart from its sessions (`cost_usd` stays the
 * sessions'), by the call's agent, the person it was asked for, or its
 * agent's team; a key with calls and no session is a row with
 * `session_count` 0, and the rows go largest session plus conversation
 * cost first. A row's `cost_usd` is null when it has calls of unknown price
 * and its known amount is 0, as the session detail reads it: 0 would read
 * as free. The totals' `cost_usd` stays the summary's and is never null.
 * `q` and `limit` leave the totals alone.
 */
export const usageBreakdownResponseSchema = z
  .object({
    rows: z.array(
      usageBreakdownFiguresSchema
        .extend({
          // The agent id, or the model as the proxy recorded it.
          key: z.string().nullable(),
          // The agent's name; for a model, the model again.
          label: z.string().nullable(),
          agent_hidden: agentHiddenSchema,
          cost_usd: costUsdSchema.nullable(),
          conversation: usageConversationCostSchema.optional(),
        })
        .strict(),
    ),
    totals: usageBreakdownFiguresSchema
      .extend({
        conversation: usageConversationCostSchema.optional(),
        session_by_requester: sessionByRequesterSchema.optional(),
      })
      .strict(),
    // Only with `limit`: the `row_count` rows past it, summed column by
    // column, so without `q` the rows and `rest` add up to the totals
    // wherever every row would. `cost_usd` is the known amounts' sum.
    rest: usageBreakdownFiguresSchema
      .extend({
        row_count: countSchema,
        conversation: usageConversationCostSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** GET /v1/usage/agent-costs: comma-separated agent ids, a page of the agent list at most. */
export const usageAgentCostsQuerySchema = z.object({
  ids: z
    .string()
    .min(1)
    .max(AGENT_IDS_MAX * 37)
    .transform((value) => value.split(","))
    .pipe(z.array(agentIdSchema).min(1).max(AGENT_IDS_MAX)),
});

/**
 * Each agent's spend since `since` (00:00 UTC FLEET_COST_DAYS back) in
 * millionths of a dollar: its sessions created since then and its
 * conversation calls made since then. An agent whose usage the caller may
 * not read, or of no agent in the workspace, has no item.
 */
export const usageAgentCostsResponseSchema = z
  .object({
    since: timestampSchema,
    items: z.array(
      z
        .object({
          agent_id: agentIdSchema,
          cost_micros: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();

export type UsageAgentCostsQuery = z.infer<typeof usageAgentCostsQuerySchema>;
export type UsageAgentCostsResponse = z.infer<
  typeof usageAgentCostsResponseSchema
>;
export type UsageSummaryScope = (typeof USAGE_SUMMARY_SCOPE_VALUES)[number];
export type UsageBreakdownBy = (typeof USAGE_BREAKDOWN_BY_VALUES)[number];
export type UsageBreakdownQuery = z.infer<typeof usageBreakdownQuerySchema>;
export type UsageBreakdownResponse = z.infer<
  typeof usageBreakdownResponseSchema
>;
export type UsageConversationCost = z.infer<typeof usageConversationCostSchema>;
export type UsagePeopleQuery = z.infer<typeof usagePeopleQuerySchema>;
export type UsagePeopleResponse = z.infer<typeof usagePeopleResponseSchema>;
export type UsageSeatTimeQuery = z.infer<typeof usageSeatTimeQuerySchema>;
export type UsageSeatTimeResponse = z.infer<typeof usageSeatTimeResponseSchema>;
export type UsageSessionsQuery = z.infer<typeof usageSessionsQuerySchema>;
export type UsageSessionsResponse = z.infer<typeof usageSessionsResponseSchema>;
export type UsageSeriesQuery = z.infer<typeof usageSeriesQuerySchema>;
export type UsageSeriesResponse = z.infer<typeof usageSeriesResponseSchema>;
export type UsageSummaryQuery = z.infer<typeof usageSummaryQuerySchema>;
export type UsageOutcomesQuery = z.infer<typeof usageOutcomesQuerySchema>;
export type UsageOutcomesResponse = z.infer<typeof usageOutcomesResponseSchema>;
export type UsageAchievementsQuery = z.infer<
  typeof usageAchievementsQuerySchema
>;
export type UsageAchievementsResponse = z.infer<
  typeof usageAchievementsResponseSchema
>;
export type UsageSummaryResponse = z.infer<typeof usageSummaryResponseSchema>;
export type UsageToolsQuery = z.infer<typeof usageToolsQuerySchema>;
export type UsageToolsResponse = z.infer<typeof usageToolsResponseSchema>;
export type UsageToolCallsQuery = z.infer<typeof usageToolCallsQuerySchema>;
export type UsageToolCallsResponse = z.infer<
  typeof usageToolCallsResponseSchema
>;
export type InstallationLimitsResponse = z.infer<
  typeof installationLimitsResponseSchema
>;
export type MemberLimitsResponse = z.infer<typeof memberLimitsResponseSchema>;
export type LimitsResponse = z.infer<typeof limitsResponseSchema>;
export type SessionUsageResponse = z.infer<typeof sessionUsageResponseSchema>;
