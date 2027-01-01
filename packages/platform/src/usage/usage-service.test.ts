import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  installationLimitsResponseSchema,
  memberLimitsResponseSchema,
  scopesForRole,
  sessionUsageResponseSchema,
  USAGE_PERIOD_MAX_DAYS,
  type UsageToolsResponse,
  usageAchievementsQuerySchema,
  usageAchievementsResponseSchema,
  usageAgentCostsQuerySchema,
  usageAgentCostsResponseSchema,
  usageBreakdownQuerySchema,
  usageBreakdownResponseSchema,
  usageOutcomesQuerySchema,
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
  usageToolCallsQuerySchema,
  usageToolCallsResponseSchema,
  usageToolsQuerySchema,
  usageToolsResponseSchema,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  EXECUTION_QUEUE_WINDOW_SEC,
  executionQueueFlowSchema,
} from "@werft-ai/contracts/execution-queue";
import { testCaller } from "@werft-ai/testkit/callers";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { SessionServiceError } from "../access-control/index.ts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type {
  InstallationLimits,
  SessionLimits,
} from "../limits/installation-limits.ts";
import { decimalUsd } from "../limits/limits-service.ts";
import type {
  ExecutionQueueFlowRecord,
  InstallationSessionCounts,
} from "../limits/ports/limits-reader.ts";
import type {
  AdminZeroedUsageRecord,
  AgentUsageSpan,
  SeatSessionRecord,
  SessionUsageRecord,
  UsageNarrow,
  UsageToolCallsFilter,
  UsageTotalsFilter,
} from "./ports/usage-reader.ts";
import { createUsageService, sumUsd } from "./usage-service.ts";

const limits: InstallationLimits &
  SessionLimits & { maxTurnSeconds: number; providerMaxRetries: number } = {
  executionSeats: { seats: 0, basis: "configured" },
  storageLimitBytes: Number.MAX_SAFE_INTEGER,
  maxTurnSeconds: 60,
  sessionCostLimitUsd: 0.0000005,
  sessionTokenLimit: null,
  providerMaxRetries: 0,
};
const readAt = new Date("2026-09-23T10:00:00.000Z");
const record: SessionUsageRecord = {
  readAt,
  sessionId: "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
  unmetered: false,
  costUsd: "0.000000",
  providerTokens: 0,
  reportedTurnCount: 0,
  unreportedTurnCount: 0,
  openTurnCount: 0,
  queuedInputCount: 0,
  estimatedCallCount: 0,
  openingTurn: null,
};

const WORKSPACE = crypto.randomUUID();
const USER = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const SERVICE_KEY_ID = crypto.randomUUID();
const AGENT = crypto.randomUUID();

function user(role: WorkspaceRole): Caller {
  return callerFor(
    {
      kind: "user",
      id: USER,
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
}

function serviceKey(): Caller {
  return callerFor(
    {
      kind: "api_key",
      id: SERVICE_KEY_ID,
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read"],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: null },
  );
}

/** Sees the session `record` names and is not told its cost. */
const COST_HIDDEN_FROM = crypto.randomUUID();
const asked: UsageTotalsFilter[] = [];
// What the reader says of the calls marked as of unknown price, and what it
// was asked for.
let unknownPrice = { callCount: 0, tokens: 0 };
const unknownPriceAsked: unknown[] = [];
let adminZeroed: AdminZeroedUsageRecord = {
  callCount: 0,
  tokens: 0,
  models: [],
};
const adminZeroedAsked: unknown[] = [];
const peopleAsked: UsageNarrow[] = [];
// The workspace's agents and their spend, as the reader would sum them.
const agentCosts = new Map<string, number>();
const costsAsked: {
  ownerId: string;
  agentIds: readonly string[];
  since: Date;
}[] = [];
const unitsAsked: string[] = [];
// What the reader says of the execution queue, and the windows asked for.
const queueHistory: ExecutionQueueFlowRecord["history"] = {
  from: new Date("2026-10-01T23:57:00.000Z"),
  sessionsInLine: [3, null, 5],
  executionSlotsUsed: [4, null, 4],
  executionSlotLimit: [4, null, 6],
};
let queueFlow: ExecutionQueueFlowRecord = {
  readAt,
  endedTurns: 0,
  claimWaitP95Ms: null,
  history: queueHistory,
  agents: [],
};
const queueFlowAsked: number[] = [];
/** The agents the caller is not told of. */
let hiddenAgents: string[] = [];
const ALL_ALONG: AgentUsageSpan = { agentId: AGENT, since: null, until: null };
let agentSpans = [ALL_ALONG];
let heldSeats: SeatSessionRecord[] = [];
const seatsAsked: unknown[] = [];
const seatTimeAsked: UsageNarrow[] = [];
const SESSION = crypto.randomUUID();
const sessionsAsked: unknown[] = [];
const noSessions = (): InstallationSessionCounts => ({
  queued: 0,
  running: 0,
  needsInput: 0,
  counted: { idle: 0, failed: 0, stopped: 0, total: 0 },
  sampled: { idle: null, failed: null, stopped: null, total: null },
});
let installationSessions = noSessions();

// A policy that finds the caller a guest with channels of their own, and the
// viewer a read across sessions must then be given whole.
const doors = {
  agentIds: [AGENT],
  conversationIds: [crypto.randomUUID()],
  guest: { publicIn: [crypto.randomUUID()], dms: true },
};
const behindDoors = {
  ...createAuthorizationPolicy(),
  privateChannelsOf: async () => ({ ...doors, pending: false }),
};
const doorsViewer = {
  userId: USER,
  apiKeyId: null,
  keyAgentId: null,
  agentIds: doors.agentIds,
  privateChannels: doors.conversationIds,
  guest: doors.guest,
};

function service(
  session: SessionUsageRecord | null = record,
  incompleteTurnCount = 0,
  authorization = createAuthorizationPolicy(),
) {
  return createUsageService({
    authorization,
    limits,
    reader: {
      installationUsage: async () => ({
        readAt,
        executionSlotsUsed: 0,
        sessionsInLine: 0,
        sessionsAfterSlotReturn: 0,
        queuedInputCount: 0,
        mentionsWaiting: 2,
        mentionsWaitingSince: readAt,
        storageUsedBytes: 0,
        storageUpdatedAt: null,
        outputsUsedBytes: 0,
        outputsUpdatedAt: null,
        outputsComplete: true,
        archivedEventsBytes: 2048,
        archivedEventsUpdatedAt: readAt,
        sessions: installationSessions,
      }),
      executionQueueFlow: async (windowSec) => {
        queueFlowAsked.push(windowSec);
        return queueFlow;
      },
      seatSessions: async (ownerId, viewer) => {
        seatsAsked.push({ ownerId, viewer });
        return heldSeats;
      },
      agentExists: async (ownerId, agentId) =>
        ownerId === WORKSPACE && agentId === AGENT,
      agentsHiddenFrom: async () => hiddenAgents,
      agentSpans: async () => agentSpans,
      agentCosts: async (ownerId, agentIds, since) => {
        costsAsked.push({ ownerId, agentIds, since });
        return new Map(
          agentIds.flatMap((id) => {
            const micros = agentCosts.get(id);
            return micros === undefined ? [] : [[id, micros] as const];
          }),
        );
      },
      sessionUsage: async () => session,
      sessionCostSeen: async (sessionId, viewer) =>
        sessionId === record.sessionId && viewer.userId !== COST_HIDDEN_FROM,
      unknownPriceUsage: async (of) => {
        unknownPriceAsked.push(of);
        return unknownPrice;
      },
      adminZeroedUsage: async (of) => {
        adminZeroedAsked.push(of);
        return adminZeroed;
      },
      usageSummary: async (filter, period) => {
        asked.push(filter);
        return {
          readAt,
          until: period.until ?? readAt,
          sessionCount: 3,
          costUsd: "1.250000",
          sessionByRequester: { personUsd: "1.000000", agentUsd: "0.250000" },
          providerTokens: 42,
          incompleteTurnCount,
          runSeconds: 90,
        };
      },
      usageSummaryGroups: async (filter, period) => {
        asked.push(filter);
        return {
          readAt,
          until: period.until ?? readAt,
          sessionCount: 3,
          costUsd: "1.250000",
          providerTokens: 42,
          incompleteTurnCount: 1,
          runSeconds: 90,
          groups: [
            {
              id: USER,
              name: "나",
              sessionCount: 2,
              costUsd: "1.000000",
              incompleteTurnCount: 0,
              runSeconds: 60,
            },
            {
              id: OTHER,
              name: "남",
              sessionCount: 1,
              costUsd: "0.250000",
              incompleteTurnCount: 1,
              runSeconds: 30,
            },
          ],
        };
      },
      usageSeries: async (filter, period, unit) => {
        asked.push(filter);
        unitsAsked.push(unit);
        return {
          readAt,
          until: period.until ?? readAt,
          buckets: [
            {
              date: "2026-10-01",
              since: new Date("2026-10-01T00:00:00.000Z"),
              until: new Date("2026-10-02T00:00:00.000Z"),
              days: 1,
              sessionCount: 2,
              costUsd: "1.000000",
              providerTokens: 40,
              incompleteTurnCount,
              runSeconds: 60,
              conversationCostUsd: "0.250000",
              conversationIncompleteCallCount: 0,
              unknownPrice: { callCount: 2, tokens: 30 },
              conversationUnknownPrice: { callCount: 4, tokens: 50 },
            },
            {
              date: "2026-10-02",
              since: new Date("2026-10-02T00:00:00.000Z"),
              until: new Date("2026-10-03T00:00:00.000Z"),
              days: 1,
              sessionCount: 0,
              costUsd: "0",
              providerTokens: 0,
              incompleteTurnCount: 0,
              runSeconds: 0,
              conversationCostUsd: "0.100000",
              conversationIncompleteCallCount: 1,
              unknownPrice: { callCount: 0, tokens: 0 },
              conversationUnknownPrice: { callCount: 0, tokens: 0 },
            },
          ],
        };
      },
      usagePeople: async (reach, period) => {
        peopleAsked.push(reach);
        return {
          readAt,
          until: period.until ?? readAt,
          people: [
            {
              userId: USER,
              label: "Alice",
              callCount: 2,
              costUsd: "0.050000",
              incompleteCallCount: 1,
              unknownPriceCallCount: 1,
            },
            {
              userId: null,
              label: null,
              callCount: 1,
              costUsd: "0.010000",
              incompleteCallCount: 0,
              unknownPriceCallCount: 0,
            },
          ],
          totals: {
            callCount: 3,
            costUsd: "0.060000",
            incompleteCallCount: 1,
            unknownPriceCallCount: 1,
          },
        };
      },
      usageSeatTime: async (reach, period) => {
        seatTimeAsked.push(reach);
        const row = { team: null, agentCount: 1, seatSeconds: 60 };
        return {
          readAt,
          until: period.until ?? readAt,
          rows: [
            { ...row, runtime: "highest" },
            { ...row, runtime: "standard" },
            { ...row, runtime: "default" },
          ],
        };
      },
      usageSessions: async (filter, options) => {
        sessionsAsked.push([filter, options]);
        return {
          readAt,
          until: options.period.until ?? readAt,
          sessions: [
            {
              sessionId: SESSION,
              title: null,
              agent: null,
              agentHidden: true,
              createdBy: { userId: USER, displayName: "Alice" },
              createdAt: readAt,
              costUsd: "1.500000",
              costComplete: false,
              providerTokens: 900,
              runSeconds: 60,
            },
          ],
        };
      },
      usageBreakdown: async (filter) => {
        asked.push(filter);
        const figures = {
          inputTokens: 1,
          outputTokens: 2,
          cacheReadInputTokens: 3,
          cacheCreationInputTokens: 4,
          cacheCreation1hInputTokens: 3,
          unknownPrice: { callCount: 0, tokens: 0 },
        };
        return {
          rows: [
            {
              key: "agt",
              label: "Bot",
              sessionCount: 2,
              costUsd: "1.000000",
              ...figures,
              conversation: {
                callCount: 3,
                costUsd: "0.060000",
                incompleteCallCount: 1,
                byClass: {
                  judgmentUsd: "0.010000",
                  turnUsd: "0.050000",
                  summaryUsd: "0",
                  otherUsd: "0",
                },
                byRequester: { personUsd: "0.050000", agentUsd: "0.010000" },
                unknownPriceCalls: {
                  callCount: 1,
                  byClass: { judgment: 1, turn: 0, summary: 0, other: 0 },
                  byRequester: { person: 0, agent: 1 },
                },
              },
            },
            {
              key: null,
              label: null,
              sessionCount: 1,
              costUsd: "0.250000",
              ...figures,
            },
          ],
          totals: {
            sessionCount: 3,
            inputTokens: 2,
            outputTokens: 4,
            cacheReadInputTokens: 6,
            cacheCreationInputTokens: 8,
            cacheCreation1hInputTokens: 6,
            costUsd: "1.250000",
            unknownPrice: { callCount: 0, tokens: 0 },
            sessionByRequester: { personUsd: "1.000000", agentUsd: "0.250000" },
          },
        };
      },
      usageTools: async (filter) => {
        asked.push(filter);
        const figures = {
          calls: 3,
          failed: 0,
          totalMs: 0,
          medianMs: 0,
          maxMs: 0,
        };
        return [
          { name: "Bash", ...figures },
          { name: "mcp__docs__find", ...figures, description: "Finds a page" },
        ];
      },
      usageToolFindings: async (filter) => {
        asked.push(filter);
        return [
          {
            kind: "slowest",
            name: "Rare",
            calls: 2,
            failed: 1,
            totalMs: 26_000,
            medianMs: 13_140,
            maxMs: 14_000,
          },
        ];
      },
      usageToolCalls: async (filter, calls) => {
        asked.push(filter);
        askedCalls.push(calls);
        return {
          calls: [
            {
              useEventId: 1,
              sessionId: record.sessionId,
              title: null,
              agent: null,
              agentHidden: true,
              occurredAt: readAt,
              durationMs: null,
              outcome: "unknown",
            },
          ],
          nextCursor: "next",
        };
      },
      usageToolDays: async (filter, tools) => {
        askedDays.push({ filter, tools });
        return [{ date: "2026-10-01", calls: 1, failed: 1 }];
      },
      usageToolHours: async (filter, tools) => {
        askedHours.push({ filter, tools });
        return [{ since: tools.period.since, calls: 1, failed: 1 }];
      },
      usageOutcomes: async (filter, period) => {
        asked.push(filter);
        const figures = {
          sessionCount: 0,
          costUsd: "0.000000",
          providerTokens: 0,
          incompleteTurnCount: 0,
          sessionsWithPr: 0,
          sessionsWithMergedPr: 0,
          prCount: 0,
          mergedPrCount: 0,
          closedPrCount: 0,
          costOfMergedSessionsUsd: "0.000000",
          mergedPrFileChanges: {
            added: 0,
            modified: 0,
            removed: 0,
            recordedPrCount: 0,
          },
          costPerMergedPrUsd: null,
          conversationCostUsd: "0.000000",
          conversationIncompleteCallCount: 0,
          conversationUnknownPriceCallCount: 2,
          unknownPrice: { callCount: 0, tokens: 0 },
        };
        return {
          ...figures,
          readAt,
          until: period.until ?? readAt,
          pullRequestsEver: false,
          groups: [],
        };
      },
      usageAchievements: async () => {
        throw new Error("not read");
      },
    },
  });
}

const askedCalls: UsageToolCallsFilter[] = [];
const askedDays: unknown[] = [];
const askedHours: unknown[] = [];

const query = (scope: "installation" | "me") =>
  usageSummaryQuerySchema.parse({ scope, since: "2026-10-01" });
const toolsQuery = (scope: "installation" | "me") =>
  usageToolsQuerySchema.parse({ scope, since: "2026-10-01" });
const callsQuery = (scope: "installation" | "me") =>
  usageToolCallsQuerySchema.parse({ scope, since: "2026-10-01" });

const tool = (
  name: string,
  figures: Partial<UsageToolsResponse["tools"][number]> = {},
) => ({
  name,
  calls: 10,
  failed: 0,
  total_ms: 0,
  median_ms: 0,
  max_ms: 0,
  description: null,
  ...figures,
});

describe("decimalUsd", () => {
  test("prints a limit exactly, however small, without exponent notation", () => {
    expect(decimalUsd(25)).toBe("25");
    expect(decimalUsd(0.01)).toBe("0.01");
    expect(decimalUsd(1e-7)).toBe("0.0000001");
    expect(decimalUsd(1.5e-7)).toBe("0.00000015");
    expect(decimalUsd(1_000_000)).toBe("1000000");
  });
});

describe("usage service", () => {
  test("a limit finer than the column survives into the contract", async () => {
    const body = await service().getInstallationLimits(user("owner"));
    expect(installationLimitsResponseSchema.parse(body).limits).toMatchObject({
      session_cost_limit_usd: "0.0000005",
      execution_slot_limit: 0,
      provider_max_retries: 0,
    });
    expect(body.usage.storage.updated_at).toBeNull();
    expect(body.usage.archived_events).toEqual({
      used_bytes: 2048,
      updated_at: readAt.toISOString(),
    });
    expect(body.usage.mentions_waiting).toEqual({
      count: 2,
      oldest_received_at: readAt.toISOString(),
    });
  });

  test("a piled-up session figure is exact to 1,000, the minute's count past it, and null (more than 1,000) while that count lags", async () => {
    // [counted at the read, the last minute's count, the figure]
    const cases: [number, number | null, number | null][] = [
      [1_000, null, 1_000],
      [1_000, 1_412_003, 1_000],
      [1_001, 1_000, null],
      [1_001, null, null],
      [1_001, 1_001, 1_001],
      [1_001, 1_412_003, 1_412_003],
    ];
    try {
      for (const [counted, sampled, figure] of cases) {
        installationSessions = {
          ...noSessions(),
          running: 1_005,
          counted: { idle: counted, failed: 0, stopped: 0, total: counted },
          sampled: { idle: sampled, failed: 0, stopped: 0, total: sampled },
        };
        const body = await service().getInstallationLimits(user("owner"));
        expect(
          installationLimitsResponseSchema.parse(body).usage.sessions,
        ).toEqual({
          queued: 0,
          // A live figure is never shortened, past 1,000 too.
          running: 1_005,
          needs_input: 0,
          idle: figure,
          failed: 0,
          stopped: 0,
          total: figure,
        });
      }
    } finally {
      installationSessions = noSessions();
    }
  });

  test("an open turn or an unreported one makes the cost incomplete", async () => {
    for (const [counts, complete] of [
      [{}, true],
      [{ openTurnCount: 1 }, false],
      [{ unreportedTurnCount: 1 }, false],
      [{ reportedTurnCount: 4 }, true],
    ] as const) {
      const usage = await service({ ...record, ...counts }).getSessionUsage(
        testCaller(WORKSPACE),
        record.sessionId,
      );
      expect(sessionUsageResponseSchema.parse(usage).cost.complete).toBe(
        complete,
      );
    }
  });

  test("the calls counted from an estimate are named in the cost", async () => {
    const usage = await service({
      ...record,
      estimatedCallCount: 3,
    }).getSessionUsage(testCaller(WORKSPACE), record.sessionId);
    expect(
      sessionUsageResponseSchema.parse(usage).cost.estimated_call_count,
    ).toBe(3);
  });

  test("the turn that opened the session reads as its cost and whether it is final, null when none did", async () => {
    for (const [openingTurn, expected] of [
      [null, null],
      [
        { costUsd: "0.250000", incompleteCallCount: 0 },
        { cost_usd: "0.250000", complete: true },
      ],
      [
        { costUsd: "0", incompleteCallCount: 2 },
        { cost_usd: "0", complete: false },
      ],
    ] as const) {
      const usage = await service({ ...record, openingTurn }).getSessionUsage(
        testCaller(WORKSPACE),
        record.sessionId,
      );
      expect(sessionUsageResponseSchema.parse(usage).opening_turn).toEqual(
        expected,
      );
    }
  });

  test("a session the reader does not show the owner is NOT_FOUND", async () => {
    const error = await service(null)
      .getSessionUsage(testCaller(WORKSPACE), record.sessionId)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionServiceError);
    expect((error as SessionServiceError).code).toBe("NOT_FOUND");
  });

  test("a session's usage is refused, not missing, to someone who sees the session and not its cost", async () => {
    const outsider = callerFor(
      {
        kind: "user",
        id: COST_HIDDEN_FROM,
        workspace_id: WORKSPACE,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
    const error = await service()
      .getSessionUsage(outsider, record.sessionId)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    expect(
      (await service().getSessionUsage(user("member"), record.sessionId)).cost
        .amount_usd,
    ).toBe(record.costUsd);
  });

  test("a zero spend under a sub-micro limit is not over budget, the next micro-dollar is", async () => {
    const zero = await service().getSessionUsage(
      testCaller(WORKSPACE),
      record.sessionId,
    );
    expect(zero.budget_exceeded).toBe(false);
    const spent = await service({
      ...record,
      costUsd: "0.000001",
    }).getSessionUsage(testCaller(WORKSPACE), record.sessionId);
    expect(spent.budget_exceeded).toBe(true);
  });

  test("a session accepted on a billing none connection reads unmetered", async () => {
    for (const [unmetered, kind, costLimit] of [
      [true, "unmetered", null],
      [false, "estimated", "0.0000005"],
    ] as const) {
      const usage = await service({ ...record, unmetered }).getSessionUsage(
        testCaller(WORKSPACE),
        record.sessionId,
      );
      const parsed = sessionUsageResponseSchema.parse(usage);
      expect(parsed.cost.kind).toBe(kind);
      expect(parsed.cost_limit_usd).toBe(costLimit);
      expect(usage.budget_exceeded).toBe(false);
    }
  });

  test("a signed-in member reads the per-session limits alone; a key reads none", async () => {
    for (const role of ["member", "owner"] as const) {
      const body = memberLimitsResponseSchema.parse(
        await service().getMemberLimits(user(role)),
      );
      expect(body.limits).toEqual({
        max_turn_seconds: 60,
        session_cost_limit_usd: "0.0000005",
        session_token_limit: null,
      });
    }
    for (const caller of [serviceKey(), testCaller(WORKSPACE)]) {
      const error = await service()
        .getMemberLimits(caller)
        .catch((caught: unknown) => caught);
      expect((error as SessionServiceError).code).toBe("FORBIDDEN");
    }
  });

  test("installation figures are refused to anyone but the owner, before anything is read", async () => {
    for (const caller of [
      user("member"),
      serviceKey(),
      testCaller(WORKSPACE),
    ]) {
      asked.length = 0;
      askedDays.length = 0;
      queueFlowAsked.length = 0;
      seatsAsked.length = 0;
      for (const read of [
        () => service().getInstallationLimits(caller),
        () => service().getExecutionQueueFlow(caller),
        () => service().getUsageSummary(caller, query("installation")),
        () => service().getUsageTools(caller, toolsQuery("installation")),
        () =>
          service().getUsageToolCalls(
            caller,
            "Bash",
            callsQuery("installation"),
          ),
      ]) {
        const error = await read().catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(SessionServiceError);
        expect((error as SessionServiceError).code).toBe("FORBIDDEN");
      }
      expect(asked).toEqual([]);
      expect(askedDays).toEqual([]);
      expect(queueFlowAsked).toEqual([]);
      expect(seatsAsked).toEqual([]);
    }
    asked.length = 0;
    await service().getUsageSummary(user("owner"), query("installation"));
    await service().getUsageTools(user("owner"), toolsQuery("installation"));
    // The tools read asks twice: the listed tools and the findings.
    expect(asked).toEqual(Array(3).fill({ kind: "installation" }));
  });

  test("the execution queue reads the last hour for an owner, and a figure with no turn behind it is null, not 0", async () => {
    queueFlowAsked.length = 0;
    for (const [record, figures] of [
      [
        { endedTurns: 0, claimWaitP95Ms: null },
        { ended_turns: null, claim_wait_p95_ms: null },
      ],
      [
        { endedTurns: 0, claimWaitP95Ms: 0 },
        { ended_turns: null, claim_wait_p95_ms: 0 },
      ],
      [
        { endedTurns: 7, claimWaitP95Ms: null },
        { ended_turns: 7, claim_wait_p95_ms: null },
      ],
      [
        { endedTurns: 42, claimWaitP95Ms: 8150 },
        { ended_turns: 42, claim_wait_p95_ms: 8150 },
      ],
    ] as const) {
      queueFlow = { readAt, ...record, history: queueHistory, agents: [] };
      const body = await service().getExecutionQueueFlow(user("owner"));
      expect(executionQueueFlowSchema.parse(body)).toMatchObject({
        window_sec: EXECUTION_QUEUE_WINDOW_SEC,
        refreshed_at: readAt.toISOString(),
        ...figures,
      });
    }
    expect(queueFlowAsked).toEqual(Array(4).fill(EXECUTION_QUEUE_WINDOW_SEC));
    expect(EXECUTION_QUEUE_WINDOW_SEC).toBe(3600);
  });

  test("the execution queue carries the per-minute samples as read, a minute no pass wrote still null", async () => {
    queueFlow = {
      readAt,
      endedTurns: 0,
      claimWaitP95Ms: null,
      history: queueHistory,
      agents: [],
    };
    const body = await service().getExecutionQueueFlow(user("owner"));
    expect(executionQueueFlowSchema.parse(body).history).toEqual({
      from: "2026-10-01T23:57:00.000Z",
      minute_sec: 60,
      sessions_in_line: [3, null, 5],
      execution_slots_used: [4, null, 4],
      execution_slot_limit: [4, null, 6],
    });
  });

  test("the sessions holding a seat are read as the caller sees them, and one without a title, an agent or a person says so", async () => {
    seatsAsked.length = 0;
    const session = {
      sessionId: crypto.randomUUID(),
      title: "Weekly summary",
      agent: { id: AGENT, name: "Reviewer" },
      createdBy: { userId: USER, displayName: "Person" },
      status: "needs_input" as const,
      state: "needs_approval" as const,
      heldSince: readAt,
    };
    const bare = {
      ...session,
      sessionId: crypto.randomUUID(),
      title: null,
      agent: null,
      createdBy: null,
      status: "running" as const,
      state: "running" as const,
    };
    heldSeats = [session, bare];
    const body = await service(record, 0, behindDoors).getExecutionQueueFlow(
      user("owner"),
    );
    heldSeats = [];
    expect(executionQueueFlowSchema.parse(body).seat_sessions).toEqual([
      {
        session_id: session.sessionId,
        title: "Weekly summary",
        agent: { id: AGENT, name: "Reviewer" },
        created_by: { user_id: USER, display_name: "Person" },
        status: "needs_input",
        state: "needs_approval",
        held_since: readAt.toISOString(),
      },
      {
        session_id: bare.sessionId,
        title: null,
        agent: null,
        created_by: null,
        status: "running",
        state: "running",
        held_since: readAt.toISOString(),
      },
    ]);
    expect(seatsAsked).toEqual([{ ownerId: WORKSPACE, viewer: doorsViewer }]);
  });

  test("the execution queue carries each agent's sessions and lines as read, in its order", async () => {
    const agent = { id: AGENT, slug: "reviewer", name: "Reviewer" };
    const triage = { id: crypto.randomUUID(), slug: "triage", name: "Triage" };
    const none = { running: 0, needsInput: 0, idle: 0 };
    queueFlow = {
      readAt,
      endedTurns: 0,
      claimWaitP95Ms: null,
      history: queueHistory,
      agents: [
        {
          agent,
          sessions: { running: 1, needsInput: 2, idle: 3 },
          seatLine: { waiting: 3, oldestWaitSec: 420 },
          modelLine: { waiting: 7, oldestWaitSec: 95 },
        },
        {
          agent: null,
          sessions: none,
          seatLine: null,
          modelLine: { waiting: 1, oldestWaitSec: 0 },
        },
        {
          agent: triage,
          sessions: none,
          seatLine: { waiting: 2, oldestWaitSec: 30 },
          modelLine: null,
        },
      ],
    };
    const body = await service().getExecutionQueueFlow(user("owner"));
    expect(executionQueueFlowSchema.parse(body).agents).toEqual([
      {
        agent,
        sessions: { running: 1, needs_input: 2, idle: 3 },
        seat_line: { waiting: 3, oldest_wait_sec: 420 },
        model_line: { waiting: 7, oldest_wait_sec: 95 },
      },
      {
        agent: null,
        sessions: { running: 0, needs_input: 0, idle: 0 },
        seat_line: null,
        model_line: { waiting: 1, oldest_wait_sec: 0 },
      },
      {
        agent: triage,
        sessions: { running: 0, needs_input: 0, idle: 0 },
        seat_line: { waiting: 2, oldest_wait_sec: 30 },
        model_line: null,
      },
    ]);
  });

  test("tools for scope=me count what the caller started, as the summary does, with a description only where one was declared", async () => {
    asked.length = 0;
    askedDays.length = 0;
    const body = await service().getUsageTools(
      user("member"),
      toolsQuery("me"),
    );
    const me = { kind: "user" as const, ownerId: WORKSPACE, userId: USER };
    // Every tool's days: the same scope and period, no name.
    expect(askedDays).toEqual([
      {
        filter: me,
        tools: { period: { since: new Date("2026-10-01T00:00:00Z") } },
      },
    ]);
    expect(usageToolsResponseSchema.parse(body)).toEqual({
      refreshed_at: expect.any(String),
      per_day: [{ date: "2026-10-01", calls: 1, failed: 1 }],
      tools: [
        tool("Bash", { calls: 3 }),
        tool("mcp__docs__find", { calls: 3, description: "Finds a page" }),
      ],
      // A finding read for the same scope, carrying its tool's figures.
      findings: [
        {
          kind: "slowest",
          name: "Rare",
          figures: {
            calls: 2,
            failed: 1,
            total_ms: 26_000,
            median_ms: 13_140,
            max_ms: 14_000,
          },
        },
      ],
    });
    expect(asked).toEqual([me, me]);
  });

  test("tools over a period longer than USAGE_PERIOD_MAX_DAYS answer as before, without per_day", async () => {
    const until = new Date("2026-10-01T00:00:00Z");
    const period = (days: number) =>
      usageToolsQuerySchema.parse({
        scope: "installation",
        since: new Date(until.getTime() - days * 86_400_000).toISOString(),
        until: until.toISOString(),
      });
    askedDays.length = 0;
    const longer = await service().getUsageTools(
      user("owner"),
      period(USAGE_PERIOD_MAX_DAYS + 1),
    );
    expect(askedDays).toEqual([]);
    expect(usageToolsResponseSchema.parse(longer)).not.toHaveProperty(
      "per_day",
    );
    const bounded = await service().getUsageTools(
      user("owner"),
      period(USAGE_PERIOD_MAX_DAYS),
    );
    expect(askedDays).toHaveLength(1);
    const { per_day: perDay, ...rest } = bounded;
    expect(perDay).toEqual([{ date: "2026-10-01", calls: 1, failed: 1 }]);
    expect(longer).toEqual({ ...rest, refreshed_at: expect.any(String) });
  });

  test("tools and one tool's calls over a day at most answer by the hour too, a longer period does not", async () => {
    const since = new Date("2026-10-01T09:00:00Z");
    const period = (ms: number) => ({
      since: since.toISOString(),
      until: new Date(since.getTime() + ms).toISOString(),
    });
    const DAY = 86_400_000;
    askedHours.length = 0;
    const tools = (ms: number) =>
      service().getUsageTools(
        user("member"),
        usageToolsQuerySchema.parse({ scope: "me", ...period(ms) }),
      );
    const calls = (ms: number) =>
      service().getUsageToolCalls(user("member"), "Bash", {
        ...callsQuery("me"),
        since,
        until: new Date(since.getTime() + ms),
      });
    expect(usageToolsResponseSchema.parse(await tools(DAY)).per_hour).toEqual([
      { since: since.toISOString(), calls: 1, failed: 1 },
    ]);
    expect(
      usageToolCallsResponseSchema.parse(await calls(DAY)).per_hour,
    ).toEqual([{ since: since.toISOString(), calls: 1 }]);
    const asked = {
      filter: { kind: "user" as const, ownerId: WORKSPACE, userId: USER },
      tools: { period: { since, until: new Date(since.getTime() + DAY) } },
    };
    expect(askedHours).toEqual([
      asked,
      { ...asked, tools: { ...asked.tools, name: "Bash" } },
    ]);
    expect(await tools(DAY + 1)).not.toHaveProperty("per_hour");
    expect(await calls(DAY + 1)).not.toHaveProperty("per_hour");
    expect(askedHours).toHaveLength(2);
  });

  test("tool calls read the caller's scope and show sessions as the caller sees them", async () => {
    asked.length = 0;
    askedCalls.length = 0;
    const body = await service().getUsageToolCalls(
      user("member"),
      "Bash",
      callsQuery("me"),
    );
    expect(usageToolCallsResponseSchema.parse(body)).toEqual({
      calls: [
        {
          session_id: record.sessionId,
          title: null,
          agent: null,
          agent_hidden: true,
          occurred_at: readAt.toISOString(),
          duration_ms: null,
          outcome: "unknown",
        },
      ],
      next_cursor: "next",
      per_day: [{ date: "2026-10-01", calls: 1 }],
    });
    expect(asked).toEqual([{ kind: "user", ownerId: WORKSPACE, userId: USER }]);
    expect(askedCalls).toEqual([
      {
        period: { since: new Date("2026-10-01T00:00:00Z") },
        name: "Bash",
        sort: "recent",
        limit: 20,
        ownerId: WORKSPACE,
        viewer: {
          userId: USER,
          apiKeyId: null,
          keyAgentId: null,
          agentIds: [],
          privateChannels: [],
        },
      },
    ]);
    await service().getUsageToolCalls(user("member"), "Bash", {
      ...callsQuery("me"),
      outcome: "failed",
    });
    expect(askedCalls.at(-1)).toMatchObject({ outcome: "failed" });
  });

  test("scope=me sums what the person started; a caller that is no person is refused", async () => {
    asked.length = 0;
    await service().getUsageSummary(user("member"), query("me"));
    expect(asked).toEqual([{ kind: "user", ownerId: WORKSPACE, userId: USER }]);
    const storedOperatorKey = callerFor(
      {
        kind: "api_key",
        id: SERVICE_KEY_ID,
        owner_id: WORKSPACE,
        workspace_id: null,
        scopes: ["sessions:read"],
      },
      { kind: "api" },
      crypto.randomUUID(),
      { creatorId: null, kind: "operator" },
    );
    for (const caller of [
      serviceKey(),
      testCaller(WORKSPACE),
      storedOperatorKey,
    ]) {
      const error = await service()
        .getUsageSummary(caller, query("me"))
        .catch((caught: unknown) => caught);
      expect((error as SessionServiceError).code).toBe("FORBIDDEN");
    }
    expect(asked).toHaveLength(1);
  });

  test("scope=agent sums one agent's sessions for its managers, after the agent is found", async () => {
    const agentQuery = (agentId: string) =>
      usageSummaryQuerySchema.parse({
        scope: "agent",
        agent_id: agentId,
        since: "2026-10-01",
      });
    asked.length = 0;
    for (const [caller, agentId, code] of [
      [user("member"), crypto.randomUUID(), "NOT_FOUND"],
      [user("owner"), crypto.randomUUID(), "NOT_FOUND"],
      [user("member"), AGENT, "FORBIDDEN"],
      [serviceKey(), AGENT, "FORBIDDEN"],
    ] as const) {
      const error = await service()
        .getUsageSummary(caller, agentQuery(agentId))
        .catch((caught: unknown) => caught);
      expect((error as SessionServiceError).code).toBe(code);
    }
    expect(asked).toEqual([]);

    const body = await service().getUsageSummary(
      user("owner"),
      agentQuery(AGENT),
    );
    expect(usageSummaryResponseSchema.parse(body)).toMatchObject({
      scope: "agent",
      session_count: 3,
    });
    expect(body).not.toHaveProperty("groups");
    expect(asked).toEqual([
      { kind: "agent", ownerId: WORKSPACE, agentId: AGENT },
    ]);
  });

  test("[보안] scope=agent sums the time the reader's team managed the agent; an owner's is all of it", async () => {
    const changedAt = "2026-10-05T00:00:00.000Z";
    const before = { agentId: AGENT, since: null, until: changedAt };
    const after = { agentId: AGENT, since: changedAt, until: null };
    const elsewhere = { ...ALL_ALONG, agentId: crypto.randomUUID() };
    const managing = createAuthorizationPolicy({
      agents: {
        agentOf: async (_workspaceId, { id }) => (id === AGENT ? AGENT : null),
        relationTo: async (_workspaceId, _agentId, userId) =>
          userId === USER ? "manager" : null,
      },
    });
    const read = async (
      caller: Caller,
      spans: AgentUsageSpan[],
      authorization?: typeof managing,
    ) => {
      asked.length = 0;
      agentSpans = spans;
      await service(record, 0, authorization).getUsageSummary(
        caller,
        usageSummaryQuerySchema.parse({
          scope: "agent",
          agent_id: AGENT,
          since: "2026-10-01",
        }),
      );
      return asked;
    };
    const all = { kind: "agent" as const, ownerId: WORKSPACE, agentId: AGENT };
    try {
      // Someone of the team that manages it now, of the one that did, and one
      // who was in both.
      expect(await read(user("member"), [elsewhere, after], managing)).toEqual([
        { ...all, spans: [after] },
      ]);
      expect(await read(user("member"), [before, elsewhere])).toEqual([
        { ...all, spans: [before] },
      ]);
      expect(await read(user("member"), [ALL_ALONG], managing)).toEqual([all]);
      expect(await read(user("owner"), [])).toEqual([all]);
    } finally {
      agentSpans = [ALL_ALONG];
    }
  });

  test("scope=agent needs agent_id and no group_by; the other scopes take agent_id as a narrowing", () => {
    for (const input of [
      { scope: "agent" },
      { scope: "agent", agent_id: AGENT, group_by: "user" },
    ]) {
      expect(
        usageSummaryQuerySchema.safeParse({ ...input, since: "2026-10-01" })
          .success,
      ).toBe(false);
    }
    expect(
      usageSummaryQuerySchema.safeParse({
        scope: "me",
        agent_id: AGENT,
        since: "2026-10-01",
      }).success,
    ).toBe(true);
  });

  test("team_id and agent_id narrow each read to the caller's workspace, and ask for no standing of their own", async () => {
    const team = crypto.randomUUID();
    const since = "2026-10-01";
    const narrow = { ownerId: WORKSPACE, teamId: team, agentId: AGENT };
    asked.length = 0;
    peopleAsked.length = 0;
    // A member reads its own sessions narrowed, though it manages no agent.
    await service().getUsageSummary(
      user("member"),
      usageSummaryQuerySchema.parse({
        scope: "me",
        team_id: team,
        agent_id: AGENT,
        since,
      }),
    );
    await service().getUsageSeries(
      user("member"),
      usageSeriesQuerySchema.parse({ scope: "me", team_id: team, since }),
    );
    await service().getUsageBreakdown(
      user("owner"),
      usageBreakdownQuerySchema.parse({
        scope: "installation",
        by: "agent",
        agent_id: AGENT,
        since,
      }),
    );
    // Omitted, the read is the one it was.
    await service().getUsageSeries(
      user("member"),
      usageSeriesQuerySchema.parse({ scope: "me", since }),
    );
    // With scope=agent, agent_id is the scope and team_id narrows it.
    await service().getUsageSummary(
      user("owner"),
      usageSummaryQuerySchema.parse({
        scope: "agent",
        agent_id: AGENT,
        team_id: team,
        since,
      }),
    );
    const outcomes = await service().getUsageOutcomes(
      user("member"),
      usageOutcomesQuerySchema.parse({ scope: "me", team_id: team, since }),
    );
    expect(outcomes.conversation_unknown_price_call_count).toBe(2);
    expect(asked).toEqual([
      { kind: "user", ownerId: WORKSPACE, userId: USER, narrow },
      {
        kind: "user",
        ownerId: WORKSPACE,
        userId: USER,
        narrow: { ownerId: WORKSPACE, teamId: team },
      },
      {
        kind: "installation",
        narrow: { ownerId: WORKSPACE, agentId: AGENT },
      },
      { kind: "user", ownerId: WORKSPACE, userId: USER },
      {
        kind: "agent",
        ownerId: WORKSPACE,
        agentId: AGENT,
        narrow: { ownerId: WORKSPACE, teamId: team },
      },
      {
        kind: "user",
        ownerId: WORKSPACE,
        userId: USER,
        narrow: { ownerId: WORKSPACE, teamId: team },
      },
    ]);
    // A team id the workspace may not have is the reader's to find empty.
    await service().getUsagePeople(
      user("owner"),
      usagePeopleQuerySchema.parse({ team_id: team, since }),
    );
    expect(peopleAsked).toEqual([{ ownerId: WORKSPACE, teamId: team }]);
    // Narrowing gives a member no people of the workspace.
    const error = await service()
      .getUsagePeople(
        user("member"),
        usagePeopleQuerySchema.parse({ team_id: team, since }),
      )
      .catch((caught: unknown) => caught);
    expect((error as SessionServiceError).code).toBe("FORBIDDEN");
  });

  // The rule GET /v1/sessions applies: a key bound to an agent reaches that
  // agent's sessions one by one, never a read across them.
  test("a key bound to an agent is refused scope=me, as it is the session list", async () => {
    const bound = createUsageService({
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            keyAgentId: crypto.randomUUID(),
          }),
        },
      }),
      limits,
      reader: {
        installationUsage: async () => {
          throw new Error("not read");
        },
        executionQueueFlow: async () => {
          throw new Error("not read");
        },
        seatSessions: async () => {
          throw new Error("not read");
        },
        agentExists: async () => false,
        agentsHiddenFrom: async () => [],
        agentSpans: async () => [],
        agentCosts: async () => new Map(),
        sessionUsage: async () => null,
        sessionCostSeen: async () => true,
        usageSummary: async () => {
          throw new Error("not read");
        },
        unknownPriceUsage: async () => {
          throw new Error("not read");
        },
        adminZeroedUsage: async () => {
          throw new Error("not read");
        },
        usageSummaryGroups: async () => {
          throw new Error("not read");
        },
        usageSeries: async () => {
          throw new Error("not read");
        },
        usageBreakdown: async () => {
          throw new Error("not read");
        },
        usagePeople: async () => {
          throw new Error("not read");
        },
        usageSeatTime: async () => {
          throw new Error("not read");
        },
        usageSessions: async () => {
          throw new Error("not read");
        },
        usageTools: async () => {
          throw new Error("not read");
        },
        usageToolFindings: async () => {
          throw new Error("not read");
        },
        usageToolCalls: async () => {
          throw new Error("not read");
        },
        usageToolDays: async () => {
          throw new Error("not read");
        },
        usageToolHours: async () => {
          throw new Error("not read");
        },
        usageOutcomes: async () => {
          throw new Error("not read");
        },
        usageAchievements: async () => {
          throw new Error("not read");
        },
      },
    });
    const error = await bound
      .getUsageSummary(serviceKey(), query("me"))
      .catch((caught: unknown) => caught);
    expect((error as SessionServiceError).code).toBe("FORBIDDEN");
    const tools = await bound
      .getUsageTools(serviceKey(), toolsQuery("me"))
      .catch((caught: unknown) => caught);
    expect((tools as SessionServiceError).code).toBe("FORBIDDEN");
  });

  test("the summary echoes the period on UTC and is incomplete while any turn is", async () => {
    const complete = usageSummaryResponseSchema.parse(
      await service().getUsageSummary(user("member"), query("me")),
    );
    expect(complete).toEqual({
      scope: "me",
      period: {
        since: "2026-10-01T00:00:00.000Z",
        until: readAt.toISOString(),
      },
      refreshed_at: readAt.toISOString(),
      session_count: 3,
      cost_usd: "1.250000",
      cost_complete: true,
      session_by_requester: { person_usd: "1.000000", agent_usd: "0.250000" },
      token_count: 42,
      unknown_price: { call_count: 0, token_count: 0 },
      unbilled: { call_count: 0, token_count: 0, models: [] },
      run_seconds: 90,
      basis: {
        sessions: "created_in_period",
        cost: "provider_usage_estimate",
        run_time: "turn_wall_clock",
      },
    });
    const open = await service(record, 1).getUsageSummary(
      user("member"),
      query("me"),
    );
    expect(open.cost_complete).toBe(false);
  });

  test("calls of unknown price are given apart, for the summary's own sessions and for one session", async () => {
    unknownPrice = { callCount: 2, tokens: 1_500 };
    unknownPriceAsked.length = 0;
    try {
      const summary = await service().getUsageSummary(
        user("member"),
        query("me"),
      );
      // No amount: the summary's cost holds none for these calls.
      expect(summary.unknown_price).toEqual({
        call_count: 2,
        token_count: 1_500,
      });
      expect(summary.cost_usd).toBe("1.250000");
      // The same sessions the summary read: its filter, and the end it read to.
      expect(unknownPriceAsked).toEqual([
        {
          filter: asked.at(-1),
          period: { since: query("me").since, until: readAt },
        },
      ]);
      const session = await service().getSessionUsage(
        testCaller(WORKSPACE),
        record.sessionId,
      );
      expect(session.unknown_price).toEqual({
        call_count: 2,
        token_count: 1_500,
      });
      expect(unknownPriceAsked.at(-1)).toEqual({ sessionId: record.sessionId });
    } finally {
      unknownPrice = { callCount: 0, tokens: 0 };
    }
  });

  test("calls the operator set to nothing are given per model, for the summary's own sessions and for one session", async () => {
    adminZeroed = {
      callCount: 3,
      tokens: 1_100_500,
      models: [
        { model: "claude-sonnet-5", callCount: 1, tokens: 1_100_000 },
        { model: "claude-haiku-5", callCount: 2, tokens: 500 },
      ],
    };
    adminZeroedAsked.length = 0;
    const figures = {
      call_count: 3,
      token_count: 1_100_500,
      models: [
        { model: "claude-sonnet-5", call_count: 1, token_count: 1_100_000 },
        { model: "claude-haiku-5", call_count: 2, token_count: 500 },
      ],
    };
    try {
      const summary = usageSummaryResponseSchema.parse(
        await service().getUsageSummary(user("member"), query("me")),
      );
      expect(summary.unbilled).toEqual(figures);
      expect(summary.cost_usd).toBe("1.250000");
      expect(adminZeroedAsked).toEqual([
        {
          filter: asked.at(-1),
          period: { since: query("me").since, until: readAt },
        },
      ]);
      const session = sessionUsageResponseSchema.parse(
        await service().getSessionUsage(
          testCaller(WORKSPACE),
          record.sessionId,
        ),
      );
      expect(session.unbilled).toEqual(figures);
      expect(adminZeroedAsked.at(-1)).toEqual({ sessionId: record.sessionId });
    } finally {
      adminZeroed = { callCount: 0, tokens: 0, models: [] };
    }
  });

  test("groups name another person only to the installation reader, and agents to anyone", async () => {
    const grouped = (
      scope: "installation" | "me",
      group_by: "agent" | "user",
    ) =>
      usageSummaryQuerySchema.parse({ scope, since: "2026-10-01", group_by });
    const names = async (
      caller: Caller,
      scope: "installation" | "me",
      by: "agent" | "user",
    ) => {
      const summary = usageSummaryResponseSchema.parse(
        await service().getUsageSummary(caller, grouped(scope, by)),
      );
      expect(summary.cost_complete).toBe(false);
      return summary.groups?.map((group) => group.name);
    };
    expect(await names(user("owner"), "installation", "user")).toEqual([
      "나",
      "남",
    ]);
    expect(await names(user("member"), "me", "user")).toEqual(["나", null]);
    expect(await names(user("member"), "me", "agent")).toEqual(["나", "남"]);
    const [mine, theirs] =
      (await service().getUsageSummary(user("owner"), grouped("me", "user")))
        .groups ?? [];
    expect(mine).toEqual({
      id: USER,
      name: "나",
      session_count: 2,
      run_seconds: 60,
      cost_usd: "1.000000",
      cost_complete: true,
    });
    expect(theirs?.cost_complete).toBe(false);
    // Without group_by the response is as before.
    expect(
      Object.hasOwn(
        await service().getUsageSummary(user("member"), query("me")),
        "groups",
      ),
    ).toBe(false);
  });

  test("a breakdown is gated like the summary and counts the four token columns", async () => {
    const breakdownQuery = (scope: "installation" | "me") =>
      usageBreakdownQuerySchema.parse({
        scope,
        since: "2026-10-01",
        by: "agent",
      });
    for (const role of ["member"] as const) {
      const error = await service()
        .getUsageBreakdown(user(role), breakdownQuery("installation"))
        .catch((caught: unknown) => caught);
      expect((error as SessionServiceError).code, role).toBe("FORBIDDEN");
    }
    const response = usageBreakdownResponseSchema.parse(
      await service().getUsageBreakdown(
        user("owner"),
        breakdownQuery("installation"),
      ),
    );
    expect(response.rows[1]).toEqual({
      key: null,
      label: null,
      session_count: 1,
      input_tokens: 1,
      output_tokens: 2,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 4,
      // A part of the cache writes: token_count stays the four columns.
      cache_creation_1h_input_tokens: 3,
      token_count: 10,
      cost_usd: "0.250000",
      unknown_price: { call_count: 0, token_count: 0 },
    });
    expect(response.totals).toMatchObject({
      cache_creation_1h_input_tokens: 6,
      token_count: 20,
      cost_usd: "1.250000",
    });
    expect(response.totals.conversation).toBeUndefined();
    const paged = usageBreakdownResponseSchema.parse(
      await service().getUsageBreakdown(
        user("owner"),
        usageBreakdownQuerySchema.parse({
          scope: "installation",
          since: "2026-10-01",
          by: "agent",
          limit: 1,
        }),
      ),
    );
    expect(paged.rest).toMatchObject({
      row_count: 1,
      cache_creation_input_tokens: 4,
      cache_creation_1h_input_tokens: 3,
    });
    expect(response.rows[0]?.conversation).toEqual({
      call_count: 3,
      cost_usd: "0.060000",
      cost_complete: false,
      by_class: {
        judgment_usd: "0.010000",
        turn_usd: "0.050000",
        summary_usd: "0",
        other_usd: "0",
      },
      by_requester: { person_usd: "0.050000", agent_usd: "0.010000" },
      unknown_price_calls: {
        call_count: 1,
        by_class: { judgment: 1, turn: 0, summary: 0, other: 0 },
        by_requester: { person: 0, agent: 1 },
      },
    });
  });

  test("sumUsd adds the printed amounts exactly, carrying past the decimal point", () => {
    expect(sumUsd(["0.999999", "0.000001"])).toBe("1.000000");
    expect(sumUsd(["9.999999", "0.000001", "90"])).toBe("100.000000");
    // As floats these would read 0.30000000000000004.
    expect(sumUsd(["0.1", "0.2"])).toBe("0.3");
    expect(sumUsd(["0.5", "0.25"])).toBe("0.75");
    expect(sumUsd(["0.000001", "-0.000002"])).toBe("-0.000001");
    expect(sumUsd(["12", "3"])).toBe("15");
    expect(sumUsd([])).toBe("0");
  });

  // A reader from before the split gives none, and the field stays out
  // rather than read as $0 for both sides.
  test("the summary and the breakdown totals carry the sessions' split by requester, and only when the reader gives it", async () => {
    const split = { person_usd: "1.000000", agent_usd: "0.250000" };
    const summary = usageSummaryResponseSchema.parse(
      await service().getUsageSummary(user("owner"), query("installation")),
    );
    expect(summary.session_by_requester).toEqual(split);
    const grouped = usageSummaryResponseSchema.parse(
      await service().getUsageSummary(
        user("owner"),
        usageSummaryQuerySchema.parse({
          scope: "installation",
          since: "2026-10-01",
          group_by: "user",
        }),
      ),
    );
    expect(grouped.session_by_requester).toBeUndefined();
    const breakdown = usageBreakdownResponseSchema.parse(
      await service().getUsageBreakdown(
        user("owner"),
        usageBreakdownQuerySchema.parse({
          scope: "installation",
          since: "2026-10-01",
          by: "agent",
        }),
      ),
    );
    expect(breakdown.totals.session_by_requester).toEqual(split);
    for (const row of breakdown.rows) {
      expect(row).not.toHaveProperty("session_by_requester");
    }
  });

  test("breakdown token counts stop at the largest safe integer as provider_tokens does", async () => {
    const max = Number.MAX_SAFE_INTEGER;
    // One session at the cap plus one more call, and two sessions at it.
    const figures = {
      sessionCount: 2,
      inputTokens: max,
      outputTokens: 1,
      cacheReadInputTokens: Number("18014398509481982"),
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      costUsd: "0.000000",
      unknownPrice: { callCount: 0, tokens: 0 },
    };
    const bound = createUsageService({
      authorization: createAuthorizationPolicy(),
      limits,
      reader: {
        installationUsage: async () => {
          throw new Error("not read");
        },
        executionQueueFlow: async () => {
          throw new Error("not read");
        },
        seatSessions: async () => {
          throw new Error("not read");
        },
        agentExists: async () => false,
        agentsHiddenFrom: async () => [],
        agentSpans: async () => [],
        agentCosts: async () => new Map(),
        sessionUsage: async () => null,
        sessionCostSeen: async () => true,
        usageSummary: async () => {
          throw new Error("not read");
        },
        unknownPriceUsage: async () => {
          throw new Error("not read");
        },
        adminZeroedUsage: async () => {
          throw new Error("not read");
        },
        usageSummaryGroups: async () => {
          throw new Error("not read");
        },
        usageSeries: async () => {
          throw new Error("not read");
        },
        usageBreakdown: async () => ({
          rows: [
            { key: "claude-opus-5-5", label: "claude-opus-5-5", ...figures },
          ],
          totals: figures,
        }),
        usagePeople: async () => {
          throw new Error("not read");
        },
        usageSeatTime: async () => {
          throw new Error("not read");
        },
        usageSessions: async () => {
          throw new Error("not read");
        },
        usageTools: async () => {
          throw new Error("not read");
        },
        usageToolFindings: async () => {
          throw new Error("not read");
        },
        usageToolCalls: async () => {
          throw new Error("not read");
        },
        usageToolDays: async () => {
          throw new Error("not read");
        },
        usageToolHours: async () => {
          throw new Error("not read");
        },
        usageOutcomes: async () => {
          throw new Error("not read");
        },
        usageAchievements: async () => {
          throw new Error("not read");
        },
      },
    });
    const response = usageBreakdownResponseSchema.parse(
      await bound.getUsageBreakdown(
        user("owner"),
        usageBreakdownQuerySchema.parse({
          scope: "installation",
          since: "2026-10-01",
          by: "model",
        }),
      ),
    );
    for (const figuresOut of [response.totals, response.rows[0]]) {
      expect(figuresOut).toMatchObject({
        input_tokens: max,
        output_tokens: 1,
        cache_read_input_tokens: max,
        token_count: max,
      });
    }
  });

  // The rollup's sums are read past the largest safe integer, as
  // provider_tokens stops there: each breakdown token figure is its
  // sum stopped at it, never past it and exact below it.
  test("breakdown token figures are their sums stopped at the largest safe integer, however far the sums go", async () => {
    const max = Number.MAX_SAFE_INTEGER;
    const count = fc.oneof(
      fc.nat(1_000_000),
      fc.nat(1_000).map((under) => max - under),
      fc
        .double({ min: max, max: 4 * max, noNaN: true })
        .map((past) => Math.floor(past)),
    );
    // Four of these add up to less than the cap, which independent draws of
    // `count` almost never do, and the sum has to be seen below it too.
    const quarter = Math.floor(max / 4);
    const share = fc.oneof(
      fc.nat(1_000_000),
      fc.nat(1_000).map((under) => quarter - under),
      fc.integer({ min: 0, max: quarter }),
    );
    const figuresOf = (token: fc.Arbitrary<number>) =>
      fc.record({
        inputTokens: token,
        outputTokens: token,
        cacheReadInputTokens: token,
        cacheCreationInputTokens: token,
        cacheCreation1hInputTokens: token,
        unknown: count,
      });
    const notRead = async () => {
      throw new Error("not read");
    };
    const breakdownOf = async (
      figures: Awaited<
        ReturnType<
          Parameters<typeof createUsageService>[0]["reader"]["usageBreakdown"]
        >
      >["totals"],
    ) =>
      usageBreakdownResponseSchema.parse(
        await createUsageService({
          authorization: createAuthorizationPolicy(),
          limits,
          reader: {
            installationUsage: notRead,
            executionQueueFlow: notRead,
            seatSessions: notRead,
            agentExists: async () => false,
            agentsHiddenFrom: async () => [],
            agentSpans: async () => [],
            agentCosts: async () => new Map(),
            sessionUsage: async () => null,
            sessionCostSeen: async () => true,
            usageSummary: notRead,
            unknownPriceUsage: notRead,
            adminZeroedUsage: notRead,
            usageSummaryGroups: notRead,
            usageSeries: notRead,
            usageBreakdown: async () => ({
              rows: [
                {
                  key: "claude-opus-5-5",
                  label: "claude-opus-5-5",
                  ...figures,
                },
              ],
              totals: figures,
            }),
            usagePeople: notRead,
            usageSeatTime: notRead,
            usageSessions: notRead,
            usageTools: notRead,
            usageToolFindings: notRead,
            usageToolCalls: notRead,
            usageToolDays: notRead,
            usageToolHours: notRead,
            usageOutcomes: notRead,
            usageAchievements: notRead,
          },
        }).getUsageBreakdown(
          user("owner"),
          usageBreakdownQuerySchema.parse({
            scope: "installation",
            since: "2026-10-01",
            by: "model",
          }),
        ),
      );
    await assertProperty(
      fc.asyncProperty(
        fc.oneof(figuresOf(count), figuresOf(share)),
        async ({ unknown, ...tokens }) => {
          const response = await breakdownOf({
            sessionCount: 1,
            ...tokens,
            costUsd: "0.000000",
            unknownPrice: { callCount: 1, tokens: unknown },
          });
          const stopped = (sum: number) => Math.min(sum, max);
          for (const figures of [response.totals, response.rows[0]]) {
            expect(figures).toMatchObject({
              input_tokens: stopped(tokens.inputTokens),
              output_tokens: stopped(tokens.outputTokens),
              cache_read_input_tokens: stopped(tokens.cacheReadInputTokens),
              cache_creation_input_tokens: stopped(
                tokens.cacheCreationInputTokens,
              ),
              cache_creation_1h_input_tokens: stopped(
                tokens.cacheCreation1hInputTokens,
              ),
              token_count: stopped(
                tokens.inputTokens +
                  tokens.outputTokens +
                  tokens.cacheReadInputTokens +
                  tokens.cacheCreationInputTokens,
              ),
              unknown_price: { call_count: 1, token_count: stopped(unknown) },
            });
          }
        },
      ),
      {
        runs: 100,
        examples: [
          [
            {
              inputTokens: max,
              outputTokens: 1,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              cacheCreation1hInputTokens: 0,
              unknown: max + 5,
            },
          ],
        ],
      },
    );
  });

  test("a breakdown row of calls of unknown price whose known amount is 0 has no cost; a row with an amount keeps it", async () => {
    const figures = (
      tokens: number,
      costUsd: string,
      unknown: { callCount: number; tokens: number },
    ) => ({
      sessionCount: 1,
      inputTokens: tokens,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      costUsd,
      unknownPrice: unknown,
    });
    const notRead = async () => {
      throw new Error("not read");
    };
    const bound = createUsageService({
      authorization: createAuthorizationPolicy(),
      limits,
      reader: {
        installationUsage: notRead,
        executionQueueFlow: notRead,
        seatSessions: notRead,
        agentExists: async () => false,
        agentsHiddenFrom: async () => [],
        agentSpans: async () => [],
        agentCosts: async () => new Map(),
        sessionUsage: async () => null,
        sessionCostSeen: async () => true,
        usageSummary: notRead,
        unknownPriceUsage: notRead,
        adminZeroedUsage: notRead,
        usageSummaryGroups: notRead,
        usageSeries: notRead,
        usageBreakdown: async () => ({
          rows: [
            {
              key: "claude-sonnet-5",
              label: "claude-sonnet-5",
              ...figures(30, "0.000084", { callCount: 0, tokens: 0 }),
            },
            {
              key: "mixed-model",
              label: "mixed-model",
              ...figures(50, "1.500000", { callCount: 3, tokens: 20 }),
            },
            {
              key: "verify-unpriced-model",
              label: "verify-unpriced-model",
              ...figures(45, "0.000000", { callCount: 2, tokens: 45 }),
            },
            // The rollup's tokens are capped and the unknown sum is not: no
            // count of tokens says whether an amount was priced.
            {
              key: "capped-mixed",
              label: "capped-mixed",
              ...figures(Number.MAX_SAFE_INTEGER, "0.000015", {
                callCount: 1,
                tokens: Number.MAX_SAFE_INTEGER + 5,
              }),
            },
            {
              key: "capped-unpriced",
              label: "capped-unpriced",
              ...figures(Number.MAX_SAFE_INTEGER, "0.000000", {
                callCount: 1,
                tokens: Number.MAX_SAFE_INTEGER - 1,
              }),
            },
          ],
          totals: {
            ...figures(125, "1.500084", { callCount: 5, tokens: 65 }),
            sessionCount: 3,
          },
        }),
        usagePeople: notRead,
        usageSeatTime: notRead,
        usageSessions: notRead,
        usageTools: notRead,
        usageToolFindings: notRead,
        usageToolCalls: notRead,
        usageToolDays: notRead,
        usageToolHours: notRead,
        usageOutcomes: notRead,
        usageAchievements: notRead,
      },
    });
    const response = usageBreakdownResponseSchema.parse(
      await bound.getUsageBreakdown(
        user("owner"),
        usageBreakdownQuerySchema.parse({
          scope: "installation",
          since: "2026-10-01",
          by: "model",
        }),
      ),
    );
    expect(
      response.rows.map((row) => [row.key, row.cost_usd, row.unknown_price]),
    ).toEqual([
      ["claude-sonnet-5", "0.000084", { call_count: 0, token_count: 0 }],
      ["mixed-model", "1.500000", { call_count: 3, token_count: 20 }],
      ["verify-unpriced-model", null, { call_count: 2, token_count: 45 }],
      [
        "capped-mixed",
        "0.000015",
        { call_count: 1, token_count: Number.MAX_SAFE_INTEGER },
      ],
      [
        "capped-unpriced",
        null,
        { call_count: 1, token_count: Number.MAX_SAFE_INTEGER - 1 },
      ],
    ]);
    // The totals stay the summary's: the known calls' cost, never null.
    expect(response.totals).toMatchObject({
      cost_usd: "1.500084",
      token_count: 125,
      unknown_price: { call_count: 5, token_count: 65 },
    });
  });

  // Keeps a filter from telling an agent the caller is not told of from none.
  test("one agent's figures answer who is not told of it as they do for none", async () => {
    hiddenAgents = [AGENT];
    const period = { since: "2026-10-01", until: "2026-10-08" };
    const ofAgent = { scope: "agent", agent_id: AGENT, ...period };
    try {
      for (const read of [
        () =>
          service().getUsageSummary(
            user("member"),
            usageSummaryQuerySchema.parse(ofAgent),
          ),
        () =>
          service().getUsagePeople(
            user("member"),
            usagePeopleQuerySchema.parse({ agent_id: AGENT, ...period }),
          ),
      ]) {
        const error = await read().catch((caught: unknown) => caught);
        expect((error as SessionServiceError).code).toBe("NOT_FOUND");
      }
    } finally {
      hiddenAgents = [];
    }
  });

  test("people: the workspace's for its owner, one agent's after it is found, nobody else's", async () => {
    const peopleQuery = (agentId?: string) =>
      usagePeopleQuerySchema.parse({
        since: "2026-10-01",
        until: "2026-10-08",
        ...(agentId === undefined ? {} : { agent_id: agentId }),
      });
    peopleAsked.length = 0;
    for (const [caller, agentId, code] of [
      [user("member"), undefined, "FORBIDDEN"],
      [serviceKey(), undefined, "FORBIDDEN"],
      [user("member"), AGENT, "FORBIDDEN"],
      [user("owner"), crypto.randomUUID(), "NOT_FOUND"],
    ] as const) {
      const error = await service()
        .getUsagePeople(caller, peopleQuery(agentId))
        .catch((caught: unknown) => caught);
      expect((error as SessionServiceError).code).toBe(code);
    }
    expect(peopleAsked).toEqual([]);

    const body = usagePeopleResponseSchema.parse(
      await service().getUsagePeople(user("owner"), peopleQuery()),
    );
    expect(body).toEqual({
      period: {
        since: "2026-10-01T00:00:00.000Z",
        until: "2026-10-08T00:00:00.000Z",
      },
      refreshed_at: readAt.toISOString(),
      agent_id: null,
      people: [
        {
          user_id: USER,
          label: "Alice",
          call_count: 2,
          cost_usd: "0.050000",
          cost_complete: false,
          unknown_price_call_count: 1,
        },
        {
          user_id: null,
          label: null,
          call_count: 1,
          cost_usd: "0.010000",
          cost_complete: true,
          unknown_price_call_count: 0,
        },
      ],
      totals: {
        call_count: 3,
        cost_usd: "0.060000",
        cost_complete: false,
        unknown_price_call_count: 1,
      },
    });
    await service().getUsagePeople(user("owner"), peopleQuery(AGENT));
    expect(peopleAsked).toEqual([
      { ownerId: WORKSPACE },
      { ownerId: WORKSPACE, agentId: AGENT },
    ]);
  });

  test("seat time: the workspace's owners alone, narrowed to a team or an agent too", async () => {
    const TEAM = crypto.randomUUID();
    const read = (caller: Caller, narrow = {}) =>
      service().getUsageSeatTime(
        caller,
        usageSeatTimeQuerySchema.parse({
          since: "2026-10-01",
          until: "2026-10-08",
          ...narrow,
        }),
      );
    seatTimeAsked.length = 0;
    for (const caller of [user("member"), serviceKey()]) {
      for (const narrow of [{}, { agent_id: AGENT }, { team_id: TEAM }]) {
        const error = await read(caller, narrow).catch((caught) => caught);
        expect((error as SessionServiceError).code).toBe("FORBIDDEN");
      }
    }
    expect(seatTimeAsked).toEqual([]);

    const row = { team: null, agent_count: 1, seat_seconds: 60 };
    expect(
      usageSeatTimeResponseSchema.parse(await read(user("owner"))),
    ).toEqual({
      period: {
        since: "2026-10-01T00:00:00.000Z",
        until: "2026-10-08T00:00:00.000Z",
      },
      refreshed_at: readAt.toISOString(),
      rows: [
        { ...row, isolation_level: "highest" },
        { ...row, isolation_level: "standard" },
        { ...row, isolation_level: "reduced" },
      ],
    });
    await read(user("owner"), { agent_id: AGENT, team_id: TEAM });
    expect(seatTimeAsked).toEqual([
      { ownerId: WORKSPACE },
      { ownerId: WORKSPACE, agentId: AGENT, teamId: TEAM },
    ]);
  });

  test("the costliest sessions: a member's own, an owner's workspace, each read as the caller", async () => {
    const read = (caller: Caller, query: object) =>
      service(record, 0, behindDoors).getUsageSessions(
        caller,
        usageSessionsQuerySchema.parse({ since: "2026-10-01", ...query }),
      );
    sessionsAsked.length = 0;
    const error = await read(user("member"), { scope: "installation" }).catch(
      (caught) => caught,
    );
    expect((error as SessionServiceError).code).toBe("FORBIDDEN");
    expect(sessionsAsked).toEqual([]);

    expect(
      usageSessionsResponseSchema.parse(
        await read(user("member"), { scope: "me", agent_id: AGENT, limit: 6 }),
      ),
    ).toEqual({
      period: {
        since: "2026-10-01T00:00:00.000Z",
        until: readAt.toISOString(),
      },
      refreshed_at: readAt.toISOString(),
      sessions: [
        {
          session_id: SESSION,
          title: null,
          agent: null,
          agent_hidden: true,
          created_by: { user_id: USER, display_name: "Alice" },
          created_at: readAt.toISOString(),
          cost_usd: "1.500000",
          cost_complete: false,
          token_count: 900,
          run_seconds: 60,
        },
      ],
    });
    await read(user("owner"), { scope: "installation", until: "2026-10-08" });
    const since = new Date("2026-10-01T00:00:00.000Z");
    const options = {
      period: { since },
      ownerId: WORKSPACE,
      viewer: doorsViewer,
    };
    expect(sessionsAsked).toEqual([
      [
        {
          kind: "user",
          ownerId: WORKSPACE,
          userId: USER,
          narrow: { ownerId: WORKSPACE, agentId: AGENT },
        },
        { ...options, limit: 6 },
      ],
      [
        { kind: "installation" },
        {
          ...options,
          period: { since, until: new Date("2026-10-08T00:00:00.000Z") },
          limit: 10,
        },
      ],
    ]);
  });

  test("a series is gated like the summary and marks only its incomplete days", async () => {
    const seriesQuery = (scope: "installation" | "me") =>
      usageSeriesQuerySchema.parse({ scope, since: "2026-10-01" });
    for (const role of ["member"] as const) {
      const error = await service()
        .getUsageSeries(user(role), seriesQuery("installation"))
        .catch((caught: unknown) => caught);
      expect((error as SessionServiceError).code, role).toBe("FORBIDDEN");
    }
    unknownPrice = { callCount: 2, tokens: 900 };
    const response = usageSeriesResponseSchema.parse(
      await service(record, 1)
        .getUsageSeries(user("owner"), seriesQuery("me"))
        .finally(() => {
          unknownPrice = { callCount: 0, tokens: 0 };
        }),
    );
    // The period the buckets cover, not a day of it.
    expect(unknownPriceAsked.at(-1)).toMatchObject({
      period: { since: new Date("2026-10-01T00:00:00.000Z"), until: readAt },
    });
    expect(response).toEqual({
      period: {
        since: "2026-10-01T00:00:00.000Z",
        until: readAt.toISOString(),
      },
      refreshed_at: readAt.toISOString(),
      bucket: "day",
      unknown_price: { call_count: 2, token_count: 900 },
      buckets: [
        {
          date: "2026-10-01",
          since: "2026-10-01T00:00:00.000Z",
          until: "2026-10-02T00:00:00.000Z",
          days: 1,
          session_count: 2,
          cost_usd: "1.000000",
          cost_complete: false,
          token_count: 40,
          run_seconds: 60,
          conversation_cost_usd: "0.250000",
          conversation_cost_complete: true,
          unknown_price: { call_count: 2, token_count: 30 },
          conversation_unknown_price: { call_count: 4, token_count: 50 },
        },
        {
          date: "2026-10-02",
          since: "2026-10-02T00:00:00.000Z",
          until: "2026-10-03T00:00:00.000Z",
          days: 1,
          session_count: 0,
          cost_usd: "0",
          cost_complete: true,
          token_count: 0,
          run_seconds: 0,
          conversation_cost_usd: "0.100000",
          conversation_cost_complete: false,
          unknown_price: { call_count: 0, token_count: 0 },
          conversation_unknown_price: { call_count: 0, token_count: 0 },
        },
      ],
    });
  });

  test("bucket=auto reads hours up to a day, days up to 31 days and weeks past that, and says which", async () => {
    unitsAsked.length = 0;
    const DAY = 86_400_000;
    const since = new Date("2026-10-01T00:00:00.000Z");
    const read = async (bucket: string, ms?: number) =>
      (
        await service().getUsageSeries(
          user("owner"),
          usageSeriesQuerySchema.parse({
            scope: "me",
            since: since.toISOString(),
            ...(ms === undefined
              ? {}
              : { until: new Date(since.getTime() + ms).toISOString() }),
            bucket,
          }),
        )
      ).bucket;
    expect([
      await read("auto", DAY),
      await read("auto", DAY + 1),
      await read("auto", 31 * DAY),
      await read("auto", 31 * DAY + 1),
      await read("auto", 90 * DAY),
      // No until: the period runs to now, months past since.
      await read("auto"),
      await read("hour", 2 * DAY),
      await read("week", DAY),
    ]).toEqual(["hour", "day", "day", "week", "week", "week", "hour", "week"]);
    expect(unitsAsked).toEqual([
      "hour",
      "day",
      "day",
      "week",
      "week",
      "week",
      "hour",
      "week",
    ]);
  });
  test("a recent achievement names its session, titles, link and file changes, never as a hidden row; the judge's estimated calls pass through", async () => {
    const notRead = async () => {
      throw new Error("not read");
    };
    const shown = {
      id: crypto.randomUUID(),
      sessionId: crypto.randomUUID(),
      sessionTitle: null,
      title: "acme/shop#7",
      link: "https://github.com/acme/shop/pull/7",
      createdAt: new Date("2026-10-02T00:00:00.000Z"),
      ruleId: crypto.randomUUID(),
      ruleTitle: "Merged PR",
      evidenceKind: "github_review" as const,
      judge: "always" as const,
      reviewState: "auto" as const,
      typeKey: "pull_request",
      typeName: "GitHub PR",
      agentId: AGENT,
      agentName: "Bot",
      sessionCostUsd: "0.500000",
      sessionAchievementCount: 1,
      fileChanges: null,
    };
    const bound = createUsageService({
      authorization: createAuthorizationPolicy(),
      limits,
      reader: {
        installationUsage: notRead,
        executionQueueFlow: notRead,
        seatSessions: notRead,
        agentExists: async () => false,
        agentsHiddenFrom: async () => [],
        agentSpans: async () => [],
        agentCosts: async () => new Map(),
        sessionUsage: async () => null,
        sessionCostSeen: async () => true,
        usageSummary: notRead,
        unknownPriceUsage: notRead,
        adminZeroedUsage: notRead,
        usageSummaryGroups: notRead,
        usageSeries: notRead,
        usageBreakdown: notRead,
        usagePeople: notRead,
        usageSeatTime: notRead,
        usageSessions: notRead,
        usageTools: notRead,
        usageToolFindings: notRead,
        usageToolCalls: notRead,
        usageToolDays: notRead,
        usageToolHours: notRead,
        usageOutcomes: notRead,
        usageAchievements: async () => ({
          readAt: new Date("2026-10-08T00:00:00.000Z"),
          until: new Date("2026-10-08T00:00:00.000Z"),
          sessionCount: 2,
          sessionsWithAchievementCount: 2,
          costUsd: "1.000000",
          incompleteTurnCount: 0,
          achievementCount: 2,
          needsReviewCount: 0,
          rejectedCount: 0,
          judgmentCount: 0,
          judgeCalls: 3,
          judgeCostUsd: "0",
          judgeEstimatedCalls: 2,
          costPerAchievementUsd: "0.500000",
          unknownPrice: { callCount: 3, tokens: 70 },
          byCategory: [],
          byType: [],
          byRule: [],
          byAgent: [
            {
              id: AGENT,
              name: "Bot",
              sessionCount: 1,
              costUsd: "0",
              achievementCount: 0,
              costPerAchievementUsd: null,
              unknownPrice: { callCount: 1, tokens: 20 },
            },
          ],
          recent: [
            {
              ...shown,
              evidenceKind: "github_pull_request",
              fileChanges: { added: 2, modified: 3, removed: 0 },
            },
          ],
        }),
      },
    });
    const body = usageAchievementsResponseSchema.parse(
      await bound.getUsageAchievements(
        user("owner"),
        usageAchievementsQuerySchema.parse({
          scope: "installation",
          since: "2026-10-01",
        }),
      ),
    );
    expect([body.judge_calls, body.judge_estimated_call_count]).toEqual([3, 2]);
    expect([
      body.unknown_price,
      body.by_agent.map((row) => row.unknown_price),
    ]).toEqual([
      { call_count: 3, token_count: 70 },
      [{ call_count: 1, token_count: 20 }],
    ]);
    expect(body.recent).toMatchObject([
      {
        hidden: false,
        session_id: shown.sessionId,
        session_title: null,
        title: shown.title,
        link: shown.link,
        file_changes: { added: 2, modified: 3, removed: 0 },
      },
    ]);
  });
});

describe("agent costs", () => {
  const MINE = crypto.randomUUID();
  const THEIRS = crypto.randomUUID();
  const IDLE = crypto.randomUUID();
  // Administers MINE alone; reads no other agent's usage.
  const adminOfMine = createAuthorizationPolicy({
    agents: {
      agentOf: async (_workspace, resource) =>
        resource.kind === "agent" ? resource.id : null,
      relationTo: async (workspace, agentId, userId) =>
        workspace === WORKSPACE && agentId === MINE && userId === USER
          ? "manager"
          : null,
    },
  });
  const read = (
    caller: Caller,
    ids: readonly string[],
    policy = createAuthorizationPolicy(),
  ) =>
    service(record, 0, policy).getUsageAgentCosts(
      caller,
      usageAgentCostsQuerySchema.parse({ ids: ids.join(",") }),
    );

  beforeEach(() => {
    agentCosts.clear();
    agentCosts.set(MINE, 96_400_000);
    agentCosts.set(THEIRS, 1_500_000);
    agentCosts.set(IDLE, 0);
    costsAsked.length = 0;
    setSystemTime(new Date("2026-12-18T15:30:00.000Z"));
  });
  afterEach(() => {
    setSystemTime();
  });

  test("a workspace owner reads every agent the reader found, in the order asked, over thirty UTC days with today the last", async () => {
    const unknown = crypto.randomUUID();
    const costs = await read(user("owner"), [THEIRS, unknown, IDLE, MINE]);
    expect(usageAgentCostsResponseSchema.parse(costs)).toEqual({
      since: "2026-11-19T00:00:00.000Z",
      items: [
        { agent_id: THEIRS, cost_micros: 1_500_000 },
        { agent_id: IDLE, cost_micros: 0 },
        { agent_id: MINE, cost_micros: 96_400_000 },
      ],
    });
    expect(costsAsked).toEqual([
      {
        ownerId: WORKSPACE,
        agentIds: [THEIRS, unknown, IDLE, MINE],
        since: new Date("2026-11-19T00:00:00.000Z"),
      },
    ]);
  });

  test("an agent's manager reads that agent alone, and the others leave no trace", async () => {
    const both = await read(user("member"), [THEIRS, MINE], adminOfMine);
    expect(both.items).toEqual([{ agent_id: MINE, cost_micros: 96_400_000 }]);
    // Asking for an agent it may not read answers as asking without it.
    expect(await read(user("member"), [MINE], adminOfMine)).toEqual(both);
  });

  test("a member who administers no agent reads none, the same as for ids of no agent", async () => {
    const stranger = await read(user("member"), [MINE, THEIRS, IDLE]);
    expect(stranger).toEqual({
      since: "2026-11-19T00:00:00.000Z",
      items: [],
    });
    expect(
      await read(user("member"), [crypto.randomUUID(), crypto.randomUUID()]),
    ).toEqual(stranger);
  });

  test("an id given twice, or in capitals, is asked for once", async () => {
    await read(user("owner"), [MINE.toUpperCase(), MINE, THEIRS]);
    expect(costsAsked.map((asked) => asked.agentIds)).toEqual([[MINE, THEIRS]]);
  });

  test("the window starts at 00:00 UTC, whatever the hour of the read", async () => {
    setSystemTime(new Date("2026-12-18T00:00:00.000Z"));
    expect((await read(user("owner"), [MINE])).since).toBe(
      "2026-11-19T00:00:00.000Z",
    );
    setSystemTime(new Date("2026-12-18T23:59:59.999Z"));
    expect((await read(user("owner"), [MINE])).since).toBe(
      "2026-11-19T00:00:00.000Z",
    );
  });
});
