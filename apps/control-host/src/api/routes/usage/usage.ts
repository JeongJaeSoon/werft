import {
  type LimitsResponse,
  limitsQuerySchema,
  limitsResponseSchema,
  sessionIdParamsSchema,
  sessionUsageResponseSchema,
  usageAchievementsQuerySchema,
  usageAchievementsResponseSchema,
  usageAgentCostsQuerySchema,
  usageAgentCostsResponseSchema,
  usageBreakdownQuerySchema,
  usageBreakdownResponseSchema,
  usageOutcomesQuerySchema,
  usageOutcomesResponseSchema,
  usagePeopleQuerySchema,
  usagePeopleResponseSchema,
  usageSeatTimeQuerySchema,
  usageSeatTimeResponseSchema,
  usageSeriesQuerySchema,
  usageSeriesResponseSchema,
  usageSessionsQuerySchema,
  usageSessionsResponseSchema,
  usageSummaryQuerySchema,
  usageSummaryResponseSchema,
  usageToolCallsParamsSchema,
  usageToolCallsQuerySchema,
  usageToolCallsResponseSchema,
  usageToolsQuerySchema,
  usageToolsResponseSchema,
} from "@werft-ai/contracts";
import { executionQueueFlowSchema } from "@werft-ai/contracts/execution-queue";
import type { UsageService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerUsageRoutes(router: ApiRouter, service: UsageService) {
  apiRoute(router, "getInstallationLimits", async (context) => {
    const { scope } = requireQuery(context, limitsQuerySchema);
    const caller = context.get("caller");
    const limits: LimitsResponse =
      scope === "me"
        ? await service.getMemberLimits(caller)
        : await service.getInstallationLimits(caller);
    return jsonWithSchema(context, limitsResponseSchema, limits);
  });

  apiRoute(router, "getExecutionQueueFlow", async (context) => {
    const flow = await service.getExecutionQueueFlow(context.get("caller"));
    return jsonWithSchema(context, executionQueueFlowSchema, flow);
  });

  apiRoute(router, "getUsageSummary", async (context) => {
    const query = requireQuery(context, usageSummaryQuerySchema);
    const summary = await service.getUsageSummary(context.get("caller"), query);
    return jsonWithSchema(context, usageSummaryResponseSchema, summary);
  });

  apiRoute(router, "getUsageOutcomes", async (context) => {
    const query = requireQuery(context, usageOutcomesQuerySchema);
    const outcomes = await service.getUsageOutcomes(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(context, usageOutcomesResponseSchema, outcomes);
  });

  apiRoute(router, "getUsageAchievements", async (context) => {
    const query = requireQuery(context, usageAchievementsQuerySchema);
    const achievements = await service.getUsageAchievements(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(
      context,
      usageAchievementsResponseSchema,
      achievements,
    );
  });

  apiRoute(router, "getUsageSeries", async (context) => {
    const query = requireQuery(context, usageSeriesQuerySchema);
    const series = await service.getUsageSeries(context.get("caller"), query);
    return jsonWithSchema(context, usageSeriesResponseSchema, series);
  });

  apiRoute(router, "getUsageBreakdown", async (context) => {
    const query = requireQuery(context, usageBreakdownQuerySchema);
    const breakdown = await service.getUsageBreakdown(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(context, usageBreakdownResponseSchema, breakdown);
  });

  apiRoute(router, "getUsageAgentCosts", async (context) => {
    const query = requireQuery(context, usageAgentCostsQuerySchema);
    const costs = await service.getUsageAgentCosts(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(context, usageAgentCostsResponseSchema, costs);
  });

  apiRoute(router, "getUsagePeople", async (context) => {
    const query = requireQuery(context, usagePeopleQuerySchema);
    const people = await service.getUsagePeople(context.get("caller"), query);
    return jsonWithSchema(context, usagePeopleResponseSchema, people);
  });

  apiRoute(router, "getUsageSeatTime", async (context) => {
    const query = requireQuery(context, usageSeatTimeQuerySchema);
    const seats = await service.getUsageSeatTime(context.get("caller"), query);
    return jsonWithSchema(context, usageSeatTimeResponseSchema, seats);
  });

  apiRoute(router, "getUsageSessions", async (context) => {
    const query = requireQuery(context, usageSessionsQuerySchema);
    const sessions = await service.getUsageSessions(
      context.get("caller"),
      query,
    );
    return jsonWithSchema(context, usageSessionsResponseSchema, sessions);
  });

  apiRoute(router, "getUsageTools", async (context) => {
    const query = requireQuery(context, usageToolsQuerySchema);
    const tools = await service.getUsageTools(context.get("caller"), query);
    return jsonWithSchema(context, usageToolsResponseSchema, tools);
  });

  apiRoute(router, "getUsageToolCalls", async (context) => {
    const params = requireParams(context, usageToolCallsParamsSchema);
    const query = requireQuery(context, usageToolCallsQuerySchema);
    const calls = await service.getUsageToolCalls(
      context.get("caller"),
      params.name,
      query,
    );
    return jsonWithSchema(context, usageToolCallsResponseSchema, calls);
  });

  apiRoute(router, "getSessionUsage", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const usage = await service.getSessionUsage(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, sessionUsageResponseSchema, usage);
  });
}
