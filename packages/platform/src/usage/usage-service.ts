import {
  INSTALLATION_CONFIG,
  type InstallationLimitsResponse,
  type MemberLimitsResponse,
  type SessionUsageResponse,
  USAGE_RECENT_ACHIEVEMENTS_LIMIT,
  USAGE_TOOLS_LIMIT,
  type UsageAchievementsQuery,
  type UsageAchievementsResponse,
  type UsageBreakdownQuery,
  type UsageBreakdownResponse,
  type UsageOutcomesQuery,
  type UsageOutcomesResponse,
  type UsagePeopleQuery,
  type UsagePeopleResponse,
  type UsageSeriesQuery,
  type UsageSeriesResponse,
  type UsageSummaryQuery,
  type UsageSummaryResponse,
  type UsageToolCallsQuery,
  type UsageToolCallsResponse,
  type UsageToolsQuery,
  type UsageToolsResponse,
} from "@werft-ai/contracts";
import {
  EXECUTION_QUEUE_HISTORY_MINUTE_SEC,
  EXECUTION_QUEUE_WINDOW_SEC,
  type ExecutionQueueFlow,
} from "@werft-ai/contracts/execution-queue";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  budgetExceeded,
  type InstallationLimits,
  readSetting,
  type SessionLimits,
  type Setting,
  STORAGE_ACCOUNTED_CONTENT,
  sessionBudgetOf,
} from "../limits/index.ts";
import type { WorkerLimits } from "../scheduler/ports/execution-backend.ts";
import { pendingField, viewerFor } from "../sessions/index.ts";
import type {
  UnknownPriceUsageRecord,
  UsageAchievementCountsRecord,
  UsageBreakdownFiguresRecord,
  UsageConversationCostRecord,
  UsageOutcomeFiguresRecord,
  UsagePeopleRecord,
  UsageReader,
  UsageSummaryFilter,
  UsageSummaryRecord,
  UsageTotalsFilter,
} from "./ports/usage-reader.ts";

/**
 * A limit as a decimal string without rounding it: the parser accepts more
 * precision than `sessions.cost_usd` keeps, and a limit shown rounded would
 * disagree with the comparison the gates make.
 */
export function decimalUsd(value: number): string {
  const text = String(value);
  const exponent = /^(\d)(?:\.(\d+))?e-(\d+)$/.exec(text);
  if (!exponent) return text;
  const [, lead, fraction = "", power] = exponent;
  return `0.${"0".repeat(Number(power) - 1)}${lead}${fraction}`;
}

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

type UsageToolRow = UsageToolsResponse["tools"][number];

function top(
  tools: readonly UsageToolRow[],
  rank: (tool: UsageToolRow) => number,
): UsageToolRow | undefined {
  let best: UsageToolRow | undefined;
  for (const tool of tools) {
    const score = rank(tool);
    if (score <= 0) continue;
    if (
      best === undefined ||
      score > rank(best) ||
      (score === rank(best) && tool.name < best.name)
    ) {
      best = tool;
    }
  }
  return best;
}

/**
 * The tool taking the most time in all, the one failing at the highest rate
 * and the one slowest per call (median), ties to the first name. A kind no
 * tool qualifies for (no time, no failure) is left out.
 */
export function toolFindings(
  tools: readonly UsageToolRow[],
): UsageToolsResponse["findings"] {
  const picks = [
    ["most_time", top(tools, (t) => t.total_ms)],
    ["fails_often", top(tools, (t) => t.failed / t.calls)],
    ["slowest", top(tools, (t) => t.median_ms)],
  ] as const;
  return picks.flatMap(([kind, tool]) =>
    tool ? [{ kind, name: tool.name }] : [],
  );
}

export function createUsageService(deps: {
  authorization: AuthorizationPolicy;
  reader: UsageReader;
  // Read per request, as the gates read them. The worker limits are what a
  // launch reserved now takes; a running worker keeps its own.
  limits: Setting<InstallationLimits & SessionLimits & WorkerLimits>;
}) {
  const { authorization, reader } = deps;
  const limitsNow = () => readSetting(deps.limits);
  // The saved setting, echoed in the fields old clients still read; it
  // enforces nothing.
  const queuedInputEcho = (limits: SessionLimits) =>
    limits.queuedInputLimitPerSession ??
    INSTALLATION_CONFIG.queued_input_limit_per_session.default;
  const unknownPriceFigures = (record: UnknownPriceUsageRecord) => ({
    call_count: record.callCount,
    token_count: saturated(record.tokens),
  });

  function requireInstallationReader(actor: Caller) {
    return requirePermitted(authorization, actor, "usage.installation_read", {
      kind: "workspace",
      id: actor.ownerId,
    });
  }

  // A personal key adds up its creator's sessions, the ones made in the
  // console included; a key nobody created adds up its own.
  async function filterFor(
    actor: Caller,
    scope: "installation" | "me",
  ): Promise<UsageSummaryFilter> {
    if (scope === "installation") {
      await requireInstallationReader(actor);
      return { kind: "installation" };
    }
    await requirePermitted(authorization, actor, "session.read", {
      kind: "session",
      id: null,
    });
    const userId = actor.actor?.userId ?? null;
    if (userId !== null) {
      return { kind: "user", ownerId: actor.ownerId, userId };
    }
    const apiKeyId = actor.actor?.apiKeyId ?? null;
    if (apiKeyId !== null) {
      return { kind: "api_key", ownerId: actor.ownerId, apiKeyId };
    }
    throw new SessionServiceError(
      "FORBIDDEN",
      "This caller started no sessions of its own to sum",
    );
  }

  // Another workspace's agent, or none, is not found for anyone; only then
  // does the caller's standing on it decide.
  async function agentFilter(
    actor: Caller,
    agentId: string | undefined,
  ): Promise<UsageTotalsFilter> {
    if (
      agentId === undefined ||
      !(await reader.agentExists(actor.ownerId, agentId))
    ) {
      throw new SessionServiceError("NOT_FOUND", "Agent not found");
    }
    await requirePermitted(authorization, actor, "usage.agent_read", {
      kind: "agent",
      id: agentId,
    });
    return { kind: "agent", ownerId: actor.ownerId, agentId };
  }

  return {
    // Settings only, with nobody's usage, so every signed-in member's; a key
    // is not a member.
    async getMemberLimits(actor: Caller): Promise<MemberLimitsResponse> {
      if (actor.actor?.principal.kind !== "user") {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a signed-in member reads its session limits",
        );
      }
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: null,
      });
      const limits = await limitsNow();
      return {
        scope: "me",
        refreshed_at: new Date().toISOString(),
        limits: {
          queued_input_limit_per_session: queuedInputEcho(limits),
          max_turn_seconds: limits.maxTurnSeconds,
          session_cost_limit_usd: decimalUsd(limits.sessionCostLimitUsd),
          session_token_limit: limits.sessionTokenLimit,
        },
      };
    },

    // Every owner's turns, so the installation readers' alone, as the limits.
    async getExecutionQueueFlow(actor: Caller): Promise<ExecutionQueueFlow> {
      await requireInstallationReader(actor);
      const flow = await reader.executionQueueFlow(EXECUTION_QUEUE_WINDOW_SEC);
      return {
        window_sec: EXECUTION_QUEUE_WINDOW_SEC,
        refreshed_at: flow.readAt.toISOString(),
        ended_turns: flow.endedTurns === 0 ? null : flow.endedTurns,
        claim_wait_p95_ms: flow.claimWaitP95Ms,
        history: {
          from: flow.history.from.toISOString(),
          minute_sec: EXECUTION_QUEUE_HISTORY_MINUTE_SEC,
          sessions_in_line: flow.history.sessionsInLine,
          execution_slots_used: flow.history.executionSlotsUsed,
          execution_slot_limit: flow.history.executionSlotLimit,
        },
      };
    },

    // Summed over every owner, so the installation owner's alone.
    async getInstallationLimits(
      actor: Caller,
    ): Promise<InstallationLimitsResponse> {
      await requireInstallationReader(actor);
      const limits = await limitsNow();
      const usage = await reader.installationUsage(sessionBudgetOf(limits));
      return {
        scope: "installation",
        refreshed_at: usage.readAt.toISOString(),
        limits: {
          execution_slot_limit: limits.executionSeats.seats,
          execution_seats_basis: limits.executionSeats.basis,
          queued_input_limit_per_session: queuedInputEcho(limits),
          storage_limit_bytes: limits.storageLimitBytes,
          max_turn_seconds: limits.maxTurnSeconds,
          session_cost_limit_usd: decimalUsd(limits.sessionCostLimitUsd),
          session_token_limit: limits.sessionTokenLimit,
          provider_max_retries: limits.providerMaxRetries,
        },
        usage: {
          execution_slots_used: usage.executionSlotsUsed,
          sessions_in_line: usage.sessionsInLine,
          sessions_waiting_after_slot_return: usage.sessionsAfterSlotReturn,
          queued_input_count: usage.queuedInputCount,
          storage: {
            used_bytes: usage.storageUsedBytes,
            accounted_content: [...STORAGE_ACCOUNTED_CONTENT],
            updated_at: usage.storageUpdatedAt?.toISOString() ?? null,
          },
          outputs: {
            used_bytes: usage.outputsUsedBytes,
            updated_at: usage.outputsUpdatedAt?.toISOString() ?? null,
            complete: usage.outputsComplete,
          },
          archived_events: {
            used_bytes: usage.archivedEventsBytes,
            updated_at: usage.archivedEventsUpdatedAt?.toISOString() ?? null,
          },
        },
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
        token_count: summary.providerTokens,
        unknown_price: unknownPriceFigures(
          await reader.unknownPriceUsage({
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
      if (query.scope === "agent") {
        const filter = await agentFilter(actor, query.agent_id);
        return totals(filter, await reader.usageSummary(filter, period));
      }
      const filter = await filterFor(actor, query.scope);
      const grouped =
        query.group_by === undefined
          ? null
          : await reader.usageSummaryGroups(filter, period, query.group_by);
      const summary = grouped ?? (await reader.usageSummary(filter, period));
      // An agent's name is on every session of it the caller reads; another
      // person is named only to the installation reader.
      const named = (id: string | null) =>
        query.group_by === "agent" ||
        filter.kind === "installation" ||
        (filter.kind === "user" && id === filter.userId);
      return {
        ...(await totals(filter, summary)),
        ...(grouped
          ? {
              groups: grouped.groups.map((group) => ({
                id: group.id,
                name: named(group.id) ? group.name : null,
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
      const filter =
        query.scope === "agent"
          ? await agentFilter(actor, query.agent_id)
          : await filterFor(actor, query.scope);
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
      });
      return {
        scope: query.scope,
        period: {
          since: query.since.toISOString(),
          until: outcomes.until.toISOString(),
        },
        refreshed_at: outcomes.readAt.toISOString(),
        ...figures(outcomes),
        ...(query.group_by === "agent"
          ? {
              groups: outcomes.groups.map((group) => ({
                id: group.id,
                name: group.name,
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
      const seen = await viewerFor(authorization, actor);
      const read = await reader.usageAchievements(filter, {
        period: {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        ...(query.scope === "agent" || query.agent_id === undefined
          ? {}
          : { agentId: query.agent_id }),
        ...(query.type_id === undefined ? {} : { typeId: query.type_id }),
        ...(query.category_id === undefined
          ? {}
          : { categoryId: query.category_id }),
        recentLimit: USAGE_RECENT_ACHIEVEMENTS_LIMIT,
        ownerId: actor.ownerId,
        viewer: seen.viewer,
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
        ...pendingField(seen.pending),
        sessions_with_achievement_count: read.sessionsWithAchievementCount,
        cost_usd: read.costUsd,
        cost_complete: read.incompleteTurnCount === 0,
        ...counts(read),
        rejected_count: read.rejectedCount,
        judgment_count: read.judgmentCount,
        judge_calls: read.judgeCalls,
        judge_cost_usd: read.judgeCostUsd,
        cost_per_achievement_usd: read.costPerAchievementUsd,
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
          id: row.id,
          name: row.name,
          session_count: row.sessionCount,
          cost_usd: row.costUsd,
          achievement_count: row.achievementCount,
          cost_per_achievement_usd: row.costPerAchievementUsd,
        })),
        recent: read.recent.map((row) => {
          const shown = {
            id: row.id,
            created_at: row.createdAt.toISOString(),
            rule_id: row.ruleId,
            rule_title: row.ruleTitle,
            evidence_kind: row.evidenceKind,
            judge: row.judge,
            review_state: row.reviewState,
            type_key: row.typeKey,
            type_name: row.typeName,
            agent_id: row.agentId,
            agent_name: row.agentName,
            session_cost_usd: row.sessionCostUsd,
            session_achievement_count: row.sessionAchievementCount,
            file_changes: row.fileChanges,
          };
          return row.hidden
            ? {
                ...shown,
                hidden: true as const,
                ...(row.link === null ? {} : { link: row.link }),
              }
            : {
                ...shown,
                hidden: false as const,
                session_id: row.sessionId,
                session_title: row.sessionTitle,
                title: row.title,
                link: row.link,
              };
        }),
      };
    },

    async getUsageSeries(
      actor: Caller,
      query: UsageSeriesQuery,
    ): Promise<UsageSeriesResponse> {
      const filter = await filterFor(actor, query.scope);
      const series = await reader.usageSeries(filter, {
        since: query.since,
        ...(query.until === undefined ? {} : { until: query.until }),
      });
      return {
        period: {
          since: query.since.toISOString(),
          until: series.until.toISOString(),
        },
        refreshed_at: series.readAt.toISOString(),
        unknown_price: unknownPriceFigures(
          await reader.unknownPriceUsage({
            filter,
            period: { since: query.since, until: series.until },
          }),
        ),
        buckets: series.buckets.map((bucket) => ({
          date: bucket.date,
          session_count: bucket.sessionCount,
          cost_usd: bucket.costUsd,
          cost_complete: bucket.incompleteTurnCount === 0,
          token_count: bucket.providerTokens,
          run_seconds: bucket.runSeconds,
          conversation_cost_usd: bucket.conversationCostUsd,
          conversation_cost_complete:
            bucket.conversationIncompleteCallCount === 0,
        })),
      };
    },

    async getUsageBreakdown(
      actor: Caller,
      query: UsageBreakdownQuery,
    ): Promise<UsageBreakdownResponse> {
      const filter = await filterFor(actor, query.scope);
      const breakdown = await reader.usageBreakdown(
        filter,
        {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
        query.by,
      );
      return {
        rows: breakdown.rows.map(
          ({ key, label, conversation, ...figures }) => ({
            key,
            label,
            ...breakdownFigures(figures),
            cost_usd: breakdownRowCost(figures),
            ...conversationOf(conversation),
          }),
        ),
        totals: {
          ...breakdownFigures(breakdown.totals),
          ...conversationOf(breakdown.totals.conversation),
        },
      };
    },

    // Each person's own conversation calls: the workspace's for its managers,
    // one agent's for that agent's admins too. Another workspace's agent is
    // not found, whoever asks.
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
        if (!(await reader.agentExists(actor.ownerId, agentId))) {
          throw new SessionServiceError("NOT_FOUND", "Agent not found");
        }
        await requirePermitted(authorization, actor, "usage.people_read", {
          kind: "agent",
          id: agentId,
        });
      }
      const read = await reader.usagePeople(
        {
          ownerId: actor.ownerId,
          ...(agentId === undefined ? {} : { agentId }),
        },
        {
          since: query.since,
          ...(query.until === undefined ? {} : { until: query.until }),
        },
      );
      const figures = (row: UsagePeopleRecord["totals"]) => ({
        call_count: row.callCount,
        cost_usd: row.costUsd,
        cost_complete: row.incompleteCallCount === 0,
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

    async getUsageTools(
      actor: Caller,
      query: UsageToolsQuery,
    ): Promise<UsageToolsResponse> {
      const filter = await filterFor(actor, query.scope);
      const rows = await reader.usageTools(
        filter,
        {
          period: {
            since: query.since,
            ...(query.until === undefined ? {} : { until: query.until }),
          },
          ...(query.agent_id === undefined ? {} : { agentId: query.agent_id }),
        },
        USAGE_TOOLS_LIMIT,
      );
      const tools = rows.map((row) => ({
        name: row.name,
        calls: row.calls,
        failed: row.failed,
        total_ms: row.totalMs,
        median_ms: row.medianMs,
        max_ms: row.maxMs,
        description: row.description ?? null,
      }));
      return { tools, findings: toolFindings(tools) };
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
        ...(query.agent_id === undefined ? {} : { agentId: query.agent_id }),
      };
      const seen = await viewerFor(authorization, actor);
      const page = await reader.usageToolCalls(filter, {
        ...tools,
        name,
        sort: query.sort,
        limit: query.limit,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ownerId: actor.ownerId,
        viewer: seen.viewer,
      });
      return {
        calls: page.calls.map((call) => ({
          session_id: call.sessionId,
          title: call.title,
          agent: call.agent,
          occurred_at: call.occurredAt.toISOString(),
          duration_ms: call.durationMs,
          outcome: call.outcome,
        })),
        next_cursor: page.nextCursor,
        per_day: await reader.usageToolDays(filter, { ...tools, name }),
        ...pendingField(seen.pending),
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
        // The predicate dispatch stops at, so this and the gate agree.
        budget_exceeded: budgetExceeded(
          {
            costUsd: Number(usage.costUsd),
            providerTokens: usage.providerTokens,
          },
          sessionBudgetOf(limits),
        ),
        queued_input_count: usage.queuedInputCount,
        queued_input_limit: queuedInputEcho(limits),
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
