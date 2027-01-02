import {
  FLEET_COST_DAYS,
  lastDaysSince,
  type SessionUsageResponse,
  USAGE_PERIOD_MAX_DAYS,
  USAGE_RECENT_ACHIEVEMENTS_LIMIT,
  USAGE_SERIES_TOP_DEFAULT,
  USAGE_TOOLS_LIMIT,
  type UsageAchievementsQuery,
  type UsageAchievementsResponse,
  type UsageAgentCostsQuery,
  type UsageAgentCostsResponse,
  type UsageBreakdownQuery,
  type UsageBreakdownResponse,
  type UsageOutcomesQuery,
  type UsageOutcomesResponse,
  type UsagePeopleQuery,
  type UsagePeopleResponse,
  type UsageSeatTimeQuery,
  type UsageSeatTimeResponse,
  type UsageSeriesQuery,
  type UsageSeriesResponse,
  type UsageSeriesUnit,
  type UsageSessionsQuery,
  type UsageSessionsResponse,
  type UsageSummaryQuery,
  type UsageSummaryResponse,
  type UsageToolCallsQuery,
  type UsageToolCallsResponse,
  type UsageToolsQuery,
  type UsageToolsResponse,
} from "@werft-ai/contracts";
import type { ExecutionQueueFlow } from "@werft-ai/contracts/execution-queue";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import {
  budgetExceeded,
  createLimitsService,
  decimalUsd,
  type InstallationLimits,
  readSetting,
  requireInstallationReader,
  type SessionLimits,
  type Setting,
  sessionBudgetOf,
} from "../limits/index.ts";
import type { WorkerLimits } from "../scheduler/ports/execution-backend.ts";
import { levelOfRuntime, viewerFor, viewerOf } from "../sessions/index.ts";
import { modelCallReaderOf } from "./model-call-reader.ts";
import type { ModelCallStore } from "./ports/model-call-store.ts";
import {
  type AdminZeroedUsageRecord,
  type AgentUsageSpan,
  HIDDEN_AGENT_ID,
  type SessionByRequesterRecord,
  type UnknownPriceUsageRecord,
  type UsageAchievementCountsRecord,
  type UsageBreakdownFiguresRecord,
  type UsageBreakdownRecord,
  type UsageConversationCostRecord,
  type UsageNarrow,
  type UsageOutcomeFiguresRecord,
  type UsagePeopleRecord,
  type UsageReader,
  type UsageSummaryFilter,
  type UsageSummaryRecord,
  type UsageToolCallRecord,
  type UsageToolRecord,
  type UsageToolsFilter,
  type UsageTotalsFilter,
} from "./ports/usage-reader.ts";

// The rollup stops each column at the largest safe integer, as
// provider_tokens stops; their sums stop there too rather than break the
// response.
const saturated = (count: number) => Math.min(count, Number.MAX_SAFE_INTEGER);

// token_count is the four columns, as the provider_tokens trigger sums them.
function conversationOf(
  record: UsageConversationCostRecord | undefined,
): Pick<UsageBreakdownResponse["totals"], "conversation"> {
  if (record === undefined) return {};
  return {
    conversation: {
      call_count: record.callCount,
      cost_usd: record.costUsd,
      cost_complete: record.incompleteCallCount === 0,
      by_class: {
        judgment_usd: record.byClass.judgmentUsd,
        turn_usd: record.byClass.turnUsd,
        summary_usd: record.byClass.summaryUsd,
        other_usd: record.byClass.otherUsd,
      },
      by_requester: {
        person_usd: record.byRequester.personUsd,
        agent_usd: record.byRequester.agentUsd,
      },
      unknown_price_calls: {
        call_count: record.unknownPriceCalls.callCount,
        by_class: record.unknownPriceCalls.byClass,
        by_requester: record.unknownPriceCalls.byRequester,
      },
    },
  };
}

function sessionByRequesterOf(
  record: SessionByRequesterRecord | undefined,
): Pick<UsageSummaryResponse, "session_by_requester"> {
  if (record === undefined) return {};
  return {
    session_by_requester: {
      person_usd: record.personUsd,
      agent_usd: record.agentUsd,
    },
  };
}

function breakdownFigures(
  figures: UsageBreakdownFiguresRecord,
): UsageBreakdownResponse["totals"] {
  const { unknownPrice } = figures;
  return {
    session_count: figures.sessionCount,
    input_tokens: saturated(figures.inputTokens),
    output_tokens: saturated(figures.outputTokens),
    cache_read_input_tokens: saturated(figures.cacheReadInputTokens),
    cache_creation_input_tokens: saturated(figures.cacheCreationInputTokens),
    cache_creation_1h_input_tokens: saturated(
      figures.cacheCreation1hInputTokens,
    ),
    token_count: saturated(
      figures.inputTokens +
        figures.outputTokens +
        figures.cacheReadInputTokens +
        figures.cacheCreationInputTokens,
    ),
    cost_usd: figures.costUsd,
    unknown_price: {
      call_count: unknownPrice.callCount,
      token_count: saturated(unknownPrice.tokens),
    },
  };
}

// A row of calls of unknown price whose known amount is 0 has no amount,
// as the session detail reads it.
function breakdownRowCost(figures: UsageBreakdownFiguresRecord): string | null {
  return figures.unknownPrice.callCount > 0 && Number(figures.costUsd) === 0
    ? null
    : figures.costUsd;
}

/**
 * Amounts as the database prints them, added exactly: as floats, a hundred
 * rows' micro-dollars would drift. The sum keeps the widest scale given.
 */
export function sumUsd(amounts: readonly string[]): string {
  const parts = amounts.map((amount) => {
    const [whole = "0", fraction = ""] = amount.split(".");
    return { whole, fraction };
  });
  const scale = Math.max(0, ...parts.map((part) => part.fraction.length));
  const total = parts.reduce(
    (sum, part) => sum + BigInt(part.whole + part.fraction.padEnd(scale, "0")),
    0n,
  );
  const digits = (total < 0n ? -total : total)
    .toString()
    .padStart(scale + 1, "0");
  const sign = total < 0n ? "-" : "";
  if (scale === 0) return `${sign}${digits}`;
  return `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

type BreakdownRowRecord = UsageBreakdownRecord["rows"][number];

// The rows past `limit`, summed as the totals sum every row.
function breakdownRest(
  rows: readonly BreakdownRowRecord[],
  talk: boolean,
): UsageBreakdownFiguresRecord & {
  conversation?: UsageConversationCostRecord;
} {
  const count = (pick: (row: BreakdownRowRecord) => number) =>
    rows.reduce((sum, row) => sum + pick(row), 0);
  const calls = rows.flatMap((row) => row.conversation ?? []);
  const usd = (pick: (call: UsageConversationCostRecord) => string) =>
    sumUsd(calls.map(pick));
  const callCount = (pick: (call: UsageConversationCostRecord) => number) =>
    calls.reduce((sum, call) => sum + pick(call), 0);
  const unpriced = (
    pick: (calls: UsageConversationCostRecord["unknownPriceCalls"]) => number,
  ) => callCount((call) => pick(call.unknownPriceCalls));
  return {
    sessionCount: count((row) => row.sessionCount),
    inputTokens: count((row) => row.inputTokens),
    outputTokens: count((row) => row.outputTokens),
    cacheReadInputTokens: count((row) => row.cacheReadInputTokens),
    cacheCreationInputTokens: count((row) => row.cacheCreationInputTokens),
    cacheCreation1hInputTokens: count((row) => row.cacheCreation1hInputTokens),
    costUsd: sumUsd(rows.map((row) => row.costUsd)),
    unknownPrice: {
      callCount: count((row) => row.unknownPrice.callCount),
      tokens: count((row) => row.unknownPrice.tokens),
    },
    ...(talk
      ? {
          conversation: {
            callCount: callCount((call) => call.callCount),
            costUsd: usd((call) => call.costUsd),
            incompleteCallCount: callCount((call) => call.incompleteCallCount),
            byClass: {
              judgmentUsd: usd((call) => call.byClass.judgmentUsd),
              turnUsd: usd((call) => call.byClass.turnUsd),
              summaryUsd: usd((call) => call.byClass.summaryUsd),
              otherUsd: usd((call) => call.byClass.otherUsd),
            },
            byRequester: {
              personUsd: usd((call) => call.byRequester.personUsd),
              agentUsd: usd((call) => call.byRequester.agentUsd),
            },
            unknownPriceCalls: {
              callCount: unpriced((of) => of.callCount),
              byClass: {
                judgment: unpriced((of) => of.byClass.judgment),
                turn: unpriced((of) => of.byClass.turn),
                summary: unpriced((of) => of.byClass.summary),
                other: unpriced((of) => of.byClass.other),
              },
              byRequester: {
                person: unpriced((of) => of.byRequester.person),
                agent: unpriced((of) => of.byRequester.agent),
              },
            },
          },
        }
      : {}),
  };
}

/**
 * The query's `team_id` and `agent_id` as a narrowing of the caller's
 * workspace. It keeps only a part of what the scope already reads, so it
 * asks for no standing of its own. With scope=agent `agent_id` is the scope.
 */
function narrowOf(
  actor: Caller,
  query: {
    scope?: string;
    team_id?: string | undefined;
    agent_id?: string | undefined;
  },
): UsageNarrow | undefined {
  const agentId = query.scope === "agent" ? undefined : query.agent_id;
  if (query.team_id === undefined && agentId === undefined) return undefined;
  return {
    ownerId: actor.ownerId,
    ...(query.team_id === undefined ? {} : { teamId: query.team_id }),
    ...(agentId === undefined ? {} : { agentId }),
  };
}

function narrowed<F extends UsageTotalsFilter>(
  filter: F,
  narrow: UsageNarrow | undefined,
): F {
  if (narrow === undefined) return filter;
  return { ...filter, narrow: { ...narrow, ...ofAgent(filter, narrow) } };
}

/**
 * The agent a read narrows to: one not named to the person answers as one
 * that does not exist.
 */
function ofAgent(
  filter: UsageTotalsFilter,
  { agentId }: { agentId?: string | undefined },
): { agentId?: string } {
  if (agentId === undefined) return {};
  const hidden =
    filter.kind === "user" &&
    filter.hiddenAgentIds?.includes(agentId.toLowerCase());
  return { agentId: hidden ? HIDDEN_AGENT_ID : agentId };
}

const namedAgent = (row: { id: string | null; name: string | null }) =>
  row.id === HIDDEN_AGENT_ID
    ? { id: null, name: null, agent_hidden: true as const }
    : { id: row.id, name: row.name };

const DAY_MS = 86_400_000;

// auto: hours up to a day, days up to 31 days, weeks past that. Without an
// until the period runs to now, as the reader reads it.
function seriesUnit(query: UsageSeriesQuery): UsageSeriesUnit {
  if (query.bucket !== "auto") return query.bucket;
  const ms = (query.until ?? new Date()).getTime() - query.since.getTime();
  if (ms <= DAY_MS) return "hour";
  return ms <= 31 * DAY_MS ? "day" : "week";
}

const toolFigures = (row: Omit<UsageToolRecord, "name" | "description">) => ({
  calls: row.calls,
  failed: row.failed,
  total_ms: row.totalMs,
  median_ms: row.medianMs,
  max_ms: row.maxMs,
});

export function createUsageService(deps: {
  authorization: AuthorizationPolicy;
  reader: UsageReader;
  // Read per request, as the gates read them. The worker limits are what a
  // launch reserved now takes; a running worker keeps its own.
  limits: Setting<InstallationLimits & SessionLimits & WorkerLimits>;
  /** Left out, no use of a tool names the model call that asked for it. */
  modelCalls?: Pick<
    ModelCallStore,
    "agentsHiddenFrom" | "agentSpans" | "ofTools"
  >;
}) {
  const { authorization, reader } = deps;
  /** Of the calls the caller may open, which are fewer than the sessions. */
  const modelCallsOf = async (
    actor: Caller,
    tools: readonly UsageToolCallRecord[],
  ): Promise<ReadonlyMap<number, string>> => {
    const userId = actor.actor?.userId ?? null;
    const { modelCalls: store } = deps;
    if (store === undefined || userId === null || tools.length === 0) {
      return new Map();
    }
    const sessions = { kind: "session", id: null } as const;
    if (!(await wouldAllow(authorization, actor, "session.read", sessions))) {
      return new Map();
    }
    const { reader: calls } = await modelCallReaderOf(
      { authorization, store },
      actor,
      userId,
      "all",
    );
    return store.ofTools(
      calls,
      tools.map(({ useEventId }) => useEventId),
    );
  };
  const limitsNow = () => readSetting(deps.limits);
  const unknownPriceFigures = (record: UnknownPriceUsageRecord) => ({
    call_count: record.callCount,
    token_count: saturated(record.tokens),
  });
  const adminZeroedFigures = (record: AdminZeroedUsageRecord) => ({
    ...unknownPriceFigures(record),
    models: record.models.map((row) => ({
      model: row.model,
      ...unknownPriceFigures(row),
    })),
  });

  // Only a signed-in person reads usage over HTTP, and adds up their own
  // sessions.
  async function filterFor(
    actor: Caller,
    scope: "installation" | "me",
  ): Promise<UsageSummaryFilter> {
    if (scope === "installation") {
      await requireInstallationReader(authorization, actor);
      return { kind: "installation" };
    }
    await requirePermitted(authorization, actor, "session.read", {
      kind: "session",
      id: null,
    });
    const userId = actor.actor?.userId ?? null;
    if (userId !== null) {
      const { viewer } = await viewerFor(authorization, actor);
      const hiddenAgentIds = await reader.agentsHiddenFrom(
        actor.ownerId,
        viewer,
      );
      return {
        kind: "user",
        ownerId: actor.ownerId,
        userId,
        ...(hiddenAgentIds.length > 0 && { hiddenAgentIds }),
      };
    }
    throw new SessionServiceError(
      "FORBIDDEN",
      "This caller started no sessions of its own to sum",
    );
  }

  // The tool calls by hour of a period a series would answer in hours for.
  const toolHours = (
    filter: UsageSummaryFilter,
    { period, ...tools }: UsageToolsFilter & { name?: string },
    until: Date,
  ) =>
    until.getTime() - period.since.getTime() > DAY_MS
      ? undefined
      : reader.usageToolHours(filter, {
          ...tools,
          period: { since: period.since, until },
        });

  // Another workspace's agent, one the caller is not told of, or none, is not
  // found.
  async function requireNamedAgent(
    actor: Caller,
    agentId: string | undefined,
  ): Promise<string> {
    const { viewer } = await viewerFor(authorization, actor);
    if (
      agentId === undefined ||
      !(await reader.agentExists(actor.ownerId, agentId)) ||
      (await reader.agentsHiddenFrom(actor.ownerId, viewer)).includes(
        agentId.toLowerCase(),
      )
    ) {
      throw new SessionServiceError("NOT_FOUND", "Agent not found");
    }
    return agentId;
  }

  /**
   * The spans of the workspace's agents `actor` reads the usage of, for the
   * one or the many asked about; undefined where nothing limits them to a
   * part: a reader of the whole installation, or no person.
   */
  async function spansOf(
    actor: Caller,
  ): Promise<readonly AgentUsageSpan[] | undefined> {
    const userId = actor.actor?.userId ?? null;
    if (
      userId === null ||
      (await wouldAllow(authorization, actor, "usage.installation_read", {
        kind: "workspace",
        id: actor.ownerId,
      }))
    ) {
      return undefined;
    }
    return reader.agentSpans(actor.ownerId, userId);
  }

  // The caller's standing on the agent decides, as it is managed now. A time
  // that ended is its team's, who may no longer be let into the agent: they
  // read that time as they read its sessions.
  const agentFilter = async (
    actor: Caller,
    asked: string | undefined,
  ): Promise<UsageTotalsFilter> => {
    const agentId = await requireNamedAgent(actor, asked);
    const all = (await spansOf(actor))?.filter(
      (span) => span.agentId === agentId.toLowerCase(),
    );
    const ended = all?.filter((span) => span.until !== null) ?? [];
    const inside =
      ended.length === 0 ||
      (await wouldAllow(authorization, actor, "usage.agent_read", {
        kind: "agent",
        id: agentId,
      }));
    if (inside) {
      await requirePermitted(authorization, actor, "usage.agent_read", {
        kind: "agent",
        id: agentId,
      });
    } else {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: null,
      });
    }
    const spans = inside ? all : ended;
    const whole =
      spans === undefined ||
      spans.some((span) => span.since === null && span.until === null);
    return {
      kind: "agent",
      ownerId: actor.ownerId,
      agentId,
      ...(!whole && { spans }),
    };
  };

  const limitsService = createLimitsService(deps);

  return {
    ...limitsService,

    // The figures count every owner's sessions; the sessions named are only
    // those the caller may read.
    async getExecutionQueueFlow(actor: Caller): Promise<ExecutionQueueFlow> {
      const flow = await limitsService.getExecutionQueueFlow(actor);
      const { viewer } = await viewerFor(authorization, actor);
      const held = await reader.seatSessions(actor.ownerId, viewer);
      return {
        ...flow,
        seat_sessions: held.map((session) => ({
          session_id: session.sessionId,
          title: session.title,
          agent: session.agent,
          created_by:
            session.createdBy === null
              ? null
              : {
                  user_id: session.createdBy.userId,
                  display_name: session.createdBy.displayName,
                },
          status: session.status,
          state: session.state,
          held_since: session.heldSince.toISOString(),
        })),
      };
    },

    async getUsageSummary(
      actor: Caller,
      query: UsageSummaryQuery,
    ): Promise<UsageSummaryResponse> {
      const period = {
        since: query.since,
        ...(query.until === undefined ? {} : { until: query.until }),
      };
      const totals = async (
        filter: UsageTotalsFilter,
        summary: UsageSummaryRecord,
      ) => ({
        scope: query.scope,
        period: {
          since: query.since.toISOString(),
          until: summary.until.toISOString(),
        },
        refreshed_at: summary.readAt.toISOString(),
        session_count: summary.sessionCount,
        cost_usd: summary.costUsd,
        cost_complete: summary.incompleteTurnCount === 0,
        ...sessionByRequesterOf(summary.sessionByRequester),
        token_count: summary.providerTokens,
        unknown_price: unknownPriceFigures(
          await reader.unknownPriceUsage({
            filter,
            period: { since: query.since, until: summary.until },
          }),
        ),
        unbilled: adminZeroedFigures(
          await reader.adminZeroedUsage({
            filter,
            period: { since: query.since, until: summary.until },
          }),
        ),
        run_seconds: summary.runSeconds,
        basis: {
          sessions: "created_in_period" as const,
          cost: "provider_usage_estimate" as const,
          run_time: "turn_wall_clock" as const,
        },
      });
      const narrow = narrowOf(actor, query);
      if (query.scope === "agent") {
        const filter = narrowed(
          await agentFilter(actor, query.agent_id),
          narrow,
        );
        return totals(filter, await reader.usageSummary(filter, period));
      }
      const filter = narrowed(await filterFor(actor, query.scope), narrow);
      const grouped =
        query.group_by === undefined
          ? null
          : await reader.usageSummaryGroups(filter, period, query.group_by);
      const summary = grouped ?? (await reader.usageSummary(filter, period));
      // Another person is named only to the installation reader.
      const named = (id: string | null) =>
        filter.kind === "installation" ||
        (filter.kind === "user" && id === filter.userId);
      return {
        ...(await totals(filter, summary)),
        ...(grouped
          ? {
              groups: grouped.groups.map((group) => ({
                ...(query.group_by === "agent"
                  ? namedAgent(group)
                  : {
                      id: group.id,
                      name: named(group.id) ? group.name : null,
                    }),
                session_count: group.sessionCount,
                run_seconds: group.runSeconds,
                cost_usd: group.costUsd,
                cost_complete: group.incompleteTurnCount === 0,
              })),
            }
          : {}),
      };
    },

    async getUsageOutcomes(
      actor: Caller,
      query: UsageOutcomesQuery,
    ): Promise<UsageOutcomesResponse> {
      const filter = narrowed(
        query.scope === "agent"
          ? await agentFilter(actor, query.agent_id)
          : await filterFor(actor, query.scope),
        narrowOf(actor, query),
      );
      const outcomes = await reader.usageOutcomes(filter, {
        since: query.since,
        ...(query.until === undefined ? {} : { until: query.until }),
      });
      const figures = (record: UsageOutcomeFiguresRecord) => ({
        session_count: record.sessionCount,
        cost_usd: record.costUsd,
        cost_complete: record.incompleteTurnCount === 0,
        token_count: record.providerTokens,
        sessions_with_pr: record.sessionsWithPr,
        sessions_with_merged_pr: record.sessionsWithMergedPr,
        pr_count: record.prCount,
        merged_pr_count: record.mergedPrCount,
        closed_pr_count: record.closedPrCount,
        merged_pr_file_changes: {
          added: record.mergedPrFileChanges.added,
          modified: record.mergedPrFileChanges.modified,
          removed: record.mergedPrFileChanges.removed,
          recorded_pr_count: record.mergedPrFileChanges.recordedPrCount,
        },
        cost_of_merged_sessions_usd: record.costOfMergedSessionsUsd,
        cost_per_merged_pr_usd: record.costPerMergedPrUsd,
        conversation_cost_usd: record.conversationCostUsd,
        conversation_cost_complete:
          record.conversationIncompleteCallCount === 0,
        unknown_price: unknownPriceFigures(record.unknownPrice),
        conversation_unknown_price_call_count:
          record.conversationUnknownPriceCallCount,
      });
      return {
        scope: query.scope,
        period: {
          since: query.since.toISOString(),
          until: outcomes.until.toISOString(),
        },
        refreshed_at: outcomes.readAt.toISOString(),
        ...figures(outcomes),
        pull_requests_ever: outcomes.pullRequestsEver,
        ...(query.group_by === "agent"
          ? {
              groups: outcomes.groups.map((group) => ({
                ...namedAgent(group),
                ...figures(group),
              })),
            }
          : {}),
      };
    },

    async getUsageAchievements(
      actor: Caller,
      query: UsageAchievementsQuery,
    ): Promise<UsageAchievementsResponse> {
      const filter =
        query.scope === "agent"
          ? await agentFilter(actor, query.agent_id)
          : await filterFor(actor, query.scope);
      const { viewer } = await viewerFor(authorization, actor);
      const read = await reader.usageAchievements(filter, {
        period: {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        ...(query.scope === "agent"
          ? {}
          : ofAgent(filter, { agentId: query.agent_id })),
        ...(query.type_id === undefined ? {} : { typeId: query.type_id }),
        ...(query.category_id === undefined
          ? {}
          : { categoryId: query.category_id }),
        recentLimit: USAGE_RECENT_ACHIEVEMENTS_LIMIT,
        ownerId: actor.ownerId,
        viewer,
      });
      const counts = (row: UsageAchievementCountsRecord) => ({
        achievement_count: row.achievementCount,
        needs_review_count: row.needsReviewCount,
      });
      return {
        scope: query.scope,
        period: {
          since: query.since.toISOString(),
          until: read.until.toISOString(),
        },
        refreshed_at: read.readAt.toISOString(),
        session_count: read.sessionCount,
        sessions_with_achievement_count: read.sessionsWithAchievementCount,
        cost_usd: read.costUsd,
        cost_complete: read.incompleteTurnCount === 0,
        ...counts(read),
        rejected_count: read.rejectedCount,
        judgment_count: read.judgmentCount,
        judge_calls: read.judgeCalls,
        judge_cost_usd: read.judgeCostUsd,
        judge_estimated_call_count: read.judgeEstimatedCalls,
        cost_per_achievement_usd: read.costPerAchievementUsd,
        unknown_price: unknownPriceFigures(read.unknownPrice),
        by_category: read.byCategory.map(({ id, name, ...row }) => ({
          id,
          name,
          ...counts(row),
        })),
        by_type: read.byType.map(({ id, key, name, ...row }) => ({
          id,
          key,
          name,
          ...counts(row),
        })),
        by_rule: read.byRule.map((row) => ({
          id: row.id,
          family_id: row.familyId,
          version: row.version,
          title: row.title,
          category_id: row.categoryId,
          category_name: row.categoryName,
          type_id: row.typeId,
          type_key: row.typeKey,
          ...counts(row),
        })),
        by_agent: read.byAgent.map((row) => ({
          ...namedAgent(row),
          session_count: row.sessionCount,
          cost_usd: row.costUsd,
          achievement_count: row.achievementCount,
          cost_per_achievement_usd: row.costPerAchievementUsd,
          unknown_price: unknownPriceFigures(row.unknownPrice),
        })),
        recent: read.recent.map((row) => ({
          id: row.id,
          created_at: row.createdAt.toISOString(),
          rule_id: row.ruleId,
          rule_title: row.ruleTitle,
          evidence_kind: row.evidenceKind,
          judge: row.judge,
          review_state: row.reviewState,
          type_key: row.typeKey,
          type_name: row.typeName,
          ...(row.agentId === HIDDEN_AGENT_ID
            ? { agent_id: null, agent_name: null, agent_hidden: true as const }
            : { agent_id: row.agentId, agent_name: row.agentName }),
          session_cost_usd: row.sessionCostUsd,
          session_achievement_count: row.sessionAchievementCount,
          file_changes: row.fileChanges,
          hidden: false as const,
          session_id: row.sessionId,
          session_title: row.sessionTitle,
          title: row.title,
          link: row.link,
        })),
      };
    },

    async getUsageSeries(
      actor: Caller,
      query: UsageSeriesQuery,
    ): Promise<UsageSeriesResponse> {
      const filter = narrowed(
        await filterFor(actor, query.scope),
        narrowOf(actor, query),
      );
      const unit = seriesUnit(query);
      const series = await reader.usageSeries(
        filter,
        {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        unit,
        query.by === undefined
          ? undefined
          : { by: query.by, top: query.top ?? USAGE_SERIES_TOP_DEFAULT },
      );
      return {
        period: {
          since: query.since.toISOString(),
          until: series.until.toISOString(),
        },
        refreshed_at: series.readAt.toISOString(),
        bucket: unit,
        ...(query.by === undefined || series.top === undefined
          ? {}
          : {
              by: query.by,
              top: series.top.map(({ key, label, kind, costUsd }) => ({
                ...(key === HIDDEN_AGENT_ID
                  ? { key: null, label: null, kind: "hidden" as const }
                  : { key, label, kind }),
                cost_usd: costUsd,
              })),
            }),
        unknown_price: unknownPriceFigures(
          await reader.unknownPriceUsage({
            filter,
            period: { since: query.since, until: series.until },
          }),
        ),
        buckets: series.buckets.map((bucket) => ({
          date: bucket.date,
          since: bucket.since.toISOString(),
          until: bucket.until.toISOString(),
          days: bucket.days,
          session_count: bucket.sessionCount,
          cost_usd: bucket.costUsd,
          cost_complete: bucket.incompleteTurnCount === 0,
          token_count: bucket.providerTokens,
          run_seconds: bucket.runSeconds,
          conversation_cost_usd: bucket.conversationCostUsd,
          conversation_cost_complete:
            bucket.conversationIncompleteCallCount === 0,
          unknown_price: unknownPriceFigures(bucket.unknownPrice),
          conversation_unknown_price: unknownPriceFigures(
            bucket.conversationUnknownPrice,
          ),
          ...(bucket.top === undefined || bucket.restCostUsd === undefined
            ? {}
            : {
                top: bucket.top.map((top) => ({
                  key: top.key === HIDDEN_AGENT_ID ? null : top.key,
                  cost_usd: top.costUsd,
                  unknown_price: unknownPriceFigures(top.unknownPrice),
                  conversation_unknown_price: unknownPriceFigures(
                    top.conversationUnknownPrice,
                  ),
                })),
                rest_cost_usd: bucket.restCostUsd,
              }),
        })),
      };
    },

    async getUsageBreakdown(
      actor: Caller,
      query: UsageBreakdownQuery,
    ): Promise<UsageBreakdownResponse> {
      const filter = narrowed(
        await filterFor(actor, query.scope),
        narrowOf(actor, query),
      );
      const breakdown = await reader.usageBreakdown(
        filter,
        {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        query.by,
      );
      const q = query.q?.toLowerCase();
      const found =
        q === undefined
          ? breakdown.rows
          : breakdown.rows.filter((row) =>
              row.label?.toLowerCase().includes(q),
            );
      const { limit } = query;
      const shown = limit === undefined ? found : found.slice(0, limit);
      const rest =
        limit === undefined
          ? undefined
          : breakdownRest(
              found.slice(limit),
              breakdown.totals.conversation !== undefined,
            );
      return {
        rows: shown.map(({ key, label, conversation, ...figures }) => ({
          ...(key === HIDDEN_AGENT_ID
            ? { key: null, label: null, agent_hidden: true as const }
            : { key, label }),
          ...breakdownFigures(figures),
          cost_usd: breakdownRowCost(figures),
          ...conversationOf(conversation),
        })),
        totals: {
          ...breakdownFigures(breakdown.totals),
          ...conversationOf(breakdown.totals.conversation),
          ...sessionByRequesterOf(breakdown.totals.sessionByRequester),
        },
        ...(rest === undefined
          ? {}
          : {
              rest: {
                row_count: found.length - shown.length,
                ...breakdownFigures(rest),
                ...conversationOf(rest.conversation),
              },
            }),
      };
    },

    // A page of agents mixes those whose usage the caller reads with those it
    // does not, so the others are left out rather than refused, and an agent
    // of no workspace of the caller's is left out the same way.
    async getUsageAgentCosts(
      actor: Caller,
      query: UsageAgentCostsQuery,
    ): Promise<UsageAgentCostsResponse> {
      const since = lastDaysSince(FLEET_COST_DAYS, new Date());
      const ids = [...new Set(query.ids.map((id) => id.toLowerCase()))];
      const spans = await spansOf(actor);
      const costs = await reader.agentCosts(actor.ownerId, ids, since, spans);
      // A list is of agents the caller is let into now; one that left their
      // team shows no cost there, though its time with them is theirs to read.
      const readable = await Promise.all(
        [...costs.keys()].map((id) =>
          wouldAllow(authorization, actor, "usage.agent_read", {
            kind: "agent",
            id,
          }),
        ),
      );
      return {
        since: since.toISOString(),
        items: [...costs].flatMap(([agentId, micros], index) =>
          readable[index]
            ? [{ agent_id: agentId, cost_micros: saturated(micros) }]
            : [],
        ),
      };
    },

    // Each person's own conversation calls, the workspace's or one agent's:
    // for the workspace's owners alone, never an agent's managers. Another
    // workspace's agent is not found, whoever asks.
    async getUsagePeople(
      actor: Caller,
      query: UsagePeopleQuery,
    ): Promise<UsagePeopleResponse> {
      const agentId = query.agent_id;
      if (agentId === undefined) {
        await requirePermitted(authorization, actor, "usage.people_read", {
          kind: "workspace",
          id: actor.ownerId,
        });
      } else {
        await requirePermitted(authorization, actor, "usage.people_read", {
          kind: "agent",
          id: await requireNamedAgent(actor, agentId),
        });
      }
      const read = await reader.usagePeople(
        narrowOf(actor, query) ?? { ownerId: actor.ownerId },
        {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
      );
      const figures = (row: UsagePeopleRecord["totals"]) => ({
        call_count: row.callCount,
        cost_usd: row.costUsd,
        cost_complete: row.incompleteCallCount === 0,
        unknown_price_call_count: row.unknownPriceCallCount,
      });
      return {
        period: {
          since: query.since.toISOString(),
          until: read.until.toISOString(),
        },
        refreshed_at: read.readAt.toISOString(),
        agent_id: agentId ?? null,
        people: read.people.map((row) => ({
          user_id: row.userId,
          label: row.label,
          ...figures(row),
        })),
        totals: figures(read.totals),
      };
    },

    // Every team's figures side by side, so for the workspace's owners alone,
    // with a team or an agent named too.
    async getUsageSeatTime(
      actor: Caller,
      query: UsageSeatTimeQuery,
    ): Promise<UsageSeatTimeResponse> {
      await requireInstallationReader(authorization, actor);
      const read = await reader.usageSeatTime(
        narrowOf(actor, query) ?? { ownerId: actor.ownerId },
        {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
      );
      return {
        period: {
          since: query.since.toISOString(),
          until: read.until.toISOString(),
        },
        refreshed_at: read.readAt.toISOString(),
        rows: read.rows.map((row) => ({
          team: row.team,
          isolation_level: levelOfRuntime(row.runtime),
          agent_count: row.agentCount,
          seat_seconds: row.seatSeconds,
        })),
      };
    },

    // The scope decides whose sessions count, the reader which of them this
    // caller may see: an owner is not shown a session that is not open to them.
    async getUsageSessions(
      actor: Caller,
      query: UsageSessionsQuery,
    ): Promise<UsageSessionsResponse> {
      const filter = narrowed(
        await filterFor(actor, query.scope),
        narrowOf(actor, query),
      );
      const { viewer } = await viewerFor(authorization, actor);
      const read = await reader.usageSessions(filter, {
        period: {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        limit: query.limit,
        ownerId: actor.ownerId,
        viewer,
      });
      return {
        period: {
          since: query.since.toISOString(),
          until: read.until.toISOString(),
        },
        refreshed_at: read.readAt.toISOString(),
        sessions: read.sessions.map((session) => ({
          session_id: session.sessionId,
          title: session.title,
          agent: session.agent,
          agent_hidden: session.agentHidden,
          created_by:
            session.createdBy === null
              ? null
              : {
                  user_id: session.createdBy.userId,
                  display_name: session.createdBy.displayName,
                },
          created_at: session.createdAt.toISOString(),
          cost_usd: session.costUsd,
          cost_complete: session.costComplete,
          token_count: session.providerTokens,
          run_seconds: session.runSeconds,
        })),
      };
    },

    async getUsageTools(
      actor: Caller,
      query: UsageToolsQuery,
    ): Promise<UsageToolsResponse> {
      const filter = await filterFor(actor, query.scope);
      const tools = {
        period: {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        ...ofAgent(filter, { agentId: query.agent_id }),
      };
      // Every date of a longer period would be thousands of rows; such a
      // period answers as before, without them.
      const readAt = new Date();
      const until = query.until ?? readAt;
      const days =
        until.getTime() - query.since.getTime() <=
        USAGE_PERIOD_MAX_DAYS * DAY_MS;
      const [rows, findings, perDay, perHour] = await Promise.all([
        reader.usageTools(filter, tools, USAGE_TOOLS_LIMIT),
        reader.usageToolFindings(filter, tools),
        days ? reader.usageToolDays(filter, tools) : undefined,
        toolHours(filter, tools, until),
      ]);
      return {
        refreshed_at: readAt.toISOString(),
        tools: rows.map((row) => ({
          name: row.name,
          ...toolFigures(row),
          description: row.description ?? null,
        })),
        findings: findings.map((finding) => ({
          kind: finding.kind,
          name: finding.name,
          figures: toolFigures(finding),
        })),
        ...(perDay === undefined ? {} : { per_day: perDay }),
        ...(perHour === undefined
          ? {}
          : {
              per_hour: perHour.map((hour) => ({
                since: hour.since.toISOString(),
                calls: hour.calls,
                failed: hour.failed,
              })),
            }),
      };
    },

    async getUsageToolCalls(
      actor: Caller,
      name: string,
      query: UsageToolCallsQuery,
    ): Promise<UsageToolCallsResponse> {
      const filter = await filterFor(actor, query.scope);
      const tools = {
        period: {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        ...ofAgent(filter, { agentId: query.agent_id }),
      };
      const { viewer } = await viewerFor(authorization, actor);
      const page = await reader.usageToolCalls(filter, {
        ...tools,
        name,
        sort: query.sort,
        ...(query.outcome === undefined ? {} : { outcome: query.outcome }),
        limit: query.limit,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ownerId: actor.ownerId,
        viewer,
      });
      const named = { ...tools, name };
      const [perDay, perHour, modelCalls] = await Promise.all([
        reader.usageToolDays(filter, named),
        toolHours(filter, named, query.until ?? new Date()),
        modelCallsOf(actor, page.calls),
      ]);
      const modelCallOf = (useEventId: number) => {
        const id = modelCalls.get(useEventId);
        return id === undefined ? {} : { model_call_id: id };
      };
      return {
        calls: page.calls.map((call) => ({
          session_id: call.sessionId,
          title: call.title,
          agent: call.agent,
          ...(call.agentHidden ? { agent_hidden: true as const } : {}),
          occurred_at: call.occurredAt.toISOString(),
          duration_ms: call.durationMs,
          outcome: call.outcome,
          ...modelCallOf(call.useEventId),
        })),
        next_cursor: page.nextCursor,
        per_day: perDay.map(({ date, calls }) => ({ date, calls })),
        ...(perHour === undefined
          ? {}
          : {
              per_hour: perHour.map(({ since, calls }) => ({
                since: since.toISOString(),
                calls,
              })),
            }),
      };
    },

    async getSessionUsage(
      actor: Caller,
      sessionId: string,
    ): Promise<SessionUsageResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const usage = await reader.sessionUsage(actor.ownerId, sessionId);
      // Another owner's session does not exist as far as this principal can
      // tell, the same answer every session read gives.
      if (!usage) {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      if (!(await reader.sessionCostSeen(sessionId, viewerOf(actor)))) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "What a session cost is read by whoever started it and the people of its agent",
          undefined,
          { reason_code: "role" },
        );
      }
      const limits = await limitsNow();
      const unknownPrice = await reader.unknownPriceUsage({ sessionId });
      return {
        session_id: usage.sessionId,
        period: "session_lifetime",
        refreshed_at: usage.readAt.toISOString(),
        cost: {
          amount_usd: usage.costUsd,
          kind: usage.unmetered ? "unmetered" : "estimated",
          source: "provider_usage",
          completeness_scope: "turn_reports",
          complete:
            usage.unreportedTurnCount === 0 && usage.openTurnCount === 0,
          reported_turn_count: usage.reportedTurnCount,
          unreported_turn_count: usage.unreportedTurnCount,
          open_turn_count: usage.openTurnCount,
          estimated_call_count: usage.estimatedCallCount,
        },
        cost_limit_usd: usage.unmetered
          ? null
          : decimalUsd(limits.sessionCostLimitUsd),
        token_count: usage.providerTokens,
        token_limit: limits.sessionTokenLimit,
        unknown_price: unknownPriceFigures(unknownPrice),
        unbilled: adminZeroedFigures(
          await reader.adminZeroedUsage({ sessionId }),
        ),
        // The predicate dispatch stops at, so this and the gate agree.
        budget_exceeded: budgetExceeded(
          {
            costUsd: Number(usage.costUsd),
            providerTokens: usage.providerTokens,
          },
          sessionBudgetOf(limits),
        ),
        queued_input_count: usage.queuedInputCount,
        opening_turn:
          usage.openingTurn === null
            ? null
            : {
                cost_usd: usage.openingTurn.costUsd,
                complete: usage.openingTurn.incompleteCallCount === 0,
              },
      };
    },
  };
}

export type UsageService = ReturnType<typeof createUsageService>;
