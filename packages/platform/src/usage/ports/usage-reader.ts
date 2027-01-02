import type {
  SessionState,
  SessionStatus,
  UsageBreakdownBy,
  UsageSeriesTopKind,
  UsageSeriesUnit,
  WorkerRuntime,
} from "@werft-ai/contracts";
import type { LimitsReader } from "../../limits/index.ts";
import type {
  SessionViewer,
  SessionViewerIdentity,
} from "../../sessions/ports/session-share-store.ts";

/**
 * One session's spend and the turns behind it, read in one statement so the
 * amount and the counts describe the same moment: a finalize landing between
 * two reads would otherwise pair an old amount with complete counts.
 */
export type SessionUsageRecord = {
  readAt: Date;
  sessionId: string;
  unmetered: boolean;
  /** `sessions.cost_usd` as the database prints the numeric. */
  costUsd: string;
  providerTokens: number;
  reportedTurnCount: number;
  unreportedTurnCount: number;
  openTurnCount: number;
  queuedInputCount: number;
  /**
   * The session's calls counted from an estimate, not from what the answer
   * said: a stream cut short, or a call of an ended attempt the reconciler
   * settled with no report.
   */
  estimatedCallCount: number;
  /**
   * The calls of the conversation turn that opened the session, apart from
   * its own cost; null when no turn opened it.
   */
  openingTurn: { costUsd: string; incompleteCallCount: number } | null;
};

/** A session that holds an execution slot now. */
export type SeatSessionRecord = {
  sessionId: string;
  /** Null for none, or withheld. */
  title: string | null;
  agent: { id: string; name: string } | null;
  /** Null when no person started it. */
  createdBy: { userId: string; displayName: string } | null;
  status: SessionStatus;
  state: SessionState;
  heldSince: Date;
};

/**
 * A part of an agent's time whose usage a person reads: while a team they are
 * inside managed it. The ends are the database's own text, as a Date would
 * cut them short; null is open.
 */
export type AgentUsageSpan = {
  agentId: string;
  since: string | null;
  until: string | null;
};

/**
 * Keeps only the sessions and conversation calls of the owner's agents that
 * the agent and team name: of a session, what was spent while the team managed
 * the agent; the session itself is of the team it was made in. An id the owner
 * does not have keeps nothing.
 */
export type UsageNarrow = {
  ownerId: string;
  teamId?: string;
  agentId?: string;
};

/**
 * Whose sessions a summary adds up: every owner's, or the ones one person
 * started in one owner partition; `narrow` keeps a part of them.
 */
export type UsageSummaryFilter = (
  | { kind: "installation" }
  | {
      kind: "user";
      ownerId: string;
      userId: string;
      /**
       * `UsageReader.agentsHiddenFrom` the person: read by agent, these are
       * one row under HIDDEN_AGENT_ID with no name.
       */
      hiddenAgentIds?: readonly string[];
    }
) & { narrow?: UsageNarrow };

/** The id no agent has, under which a read by agent puts the hidden ones. */
export const HIDDEN_AGENT_ID = "00000000-0000-0000-0000-000000000000";

export type UsageTotalsFilter =
  | UsageSummaryFilter
  // Started from any release of the agent, whoever started them; with `spans`,
  // in one of them.
  | {
      kind: "agent";
      ownerId: string;
      agentId: string;
      spans?: readonly AgentUsageSpan[];
      narrow?: UsageNarrow;
    };

/**
 * The calls marked as of unknown price (`provider_usage.price_unknown`) of
 * one session, or of the sessions a summary adds up.
 */
export type UnknownPriceUsageRecord = {
  callCount: number;
  /** The four token columns, as the provider_tokens trigger sums them. */
  tokens: number;
};

/**
 * The calls marked as set to nothing by the operator (`unbilled`) among
 * the sessions' calls their token count adds up; a conversation call keeps
 * its mark but is not counted. Each model is the one the request named,
 * most tokens first.
 */
export type AdminZeroedUsageRecord = UnknownPriceUsageRecord & {
  models: (UnknownPriceUsageRecord & { model: string })[];
};

/** Sessions created in [since, until), read in one statement. */
export type UsageSummaryRecord = {
  readAt: Date;
  /** `until` as asked, or `readAt` when it was not. */
  until: Date;
  sessionCount: number;
  /** The sum of `sessions.cost_usd` as the database prints the numeric. */
  costUsd: string;
  sessionByRequester?: SessionByRequesterRecord;
  providerTokens: number;
  /** Ended turns without a cost report plus open turns. */
  incompleteTurnCount: number;
  runSeconds: number;
};

/**
 * `costUsd` split by who started each session: a person, or an API key
 * (`created_by_user_id` or `created_by_api_key_id`), and neither.
 */
export type SessionByRequesterRecord = { personUsd: string; agentUsd: string };

/** One agent's or user's share of a summary; a null id is the sessions without one. */
export type UsageSummaryGroupRecord = {
  id: string | null;
  /** The agent's name or the user's display name. */
  name: string | null;
  sessionCount: number;
  costUsd: string;
  incompleteTurnCount: number;
  /** The floor of the running total minus the floor of the one before. */
  runSeconds: number;
};

/** A summary and its groups from one statement, so they always add up. */
export type UsageSummaryGroupsRecord = UsageSummaryRecord & {
  groups: UsageSummaryGroupRecord[];
};

/** One bucket of a series: `UsageSummaryRecord`'s figures for its span. */
export type UsageSeriesBucketRecord = {
  /** YYYY-MM-DD, the bucket's first UTC day. */
  date: string;
  /** The bucket's span cut to the period. */
  since: Date;
  until: Date;
  /** The UTC days the span touches. */
  days: number;
  sessionCount: number;
  costUsd: string;
  providerTokens: number;
  incompleteTurnCount: number;
  /** The floor of the running total minus the floor of the one before. */
  runSeconds: number;
  /** The conversation calls created in the bucket. */
  conversationCostUsd: string;
  conversationIncompleteCallCount: number;
  /** Of the calls of the sessions the bucket counts. */
  unknownPrice: UnknownPriceUsageRecord;
  /** Of the conversation calls `conversationCostUsd` sums. */
  conversationUnknownPrice: UnknownPriceUsageRecord;
  /**
   * With a split: the period's top keys' share of the sessions' and the
   * calls' cost, in the order of `UsageSeriesRecord.top`, and the rest.
   */
  top?: {
    key: string | null;
    costUsd: string;
    unknownPrice: UnknownPriceUsageRecord;
    conversationUnknownPrice: UnknownPriceUsageRecord;
  }[];
  restCostUsd?: string;
};

/** Split each bucket's cost by `by` into the period's `top` keys and the rest. */
export type UsageSeriesSplit = { by: UsageBreakdownBy; top: number };

/**
 * Every UTC hour, day or week [since, until) touches, read in one statement.
 * Weeks end at until, so the first may be shorter.
 */
export type UsageSeriesRecord = {
  readAt: Date;
  until: Date;
  buckets: UsageSeriesBucketRecord[];
  /** With a split: its keys over the whole period, largest cost first. */
  top?: {
    key: string | null;
    label: string | null;
    kind: UsageSeriesTopKind;
    costUsd: string;
  }[];
};

/** The summary's sessions with the pull requests they opened. */
export type UsageOutcomeFiguresRecord = {
  sessionCount: number;
  costUsd: string;
  providerTokens: number;
  incompleteTurnCount: number;
  sessionsWithPr: number;
  sessionsWithMergedPr: number;
  prCount: number;
  mergedPrCount: number;
  closedPrCount: number;
  costOfMergedSessionsUsd: string;
  /**
   * The files of the merged pull requests whose files were read at the merge,
   * `recordedPrCount` of them, by what the merge did to each.
   */
  mergedPrFileChanges: {
    added: number;
    modified: number;
    removed: number;
    recordedPrCount: number;
  };
  /**
   * Every session's cost and its opening turns' over the merged count, to
   * six places; null with none.
   */
  costPerMergedPrUsd: string | null;
  /** The calls of the conversation turns that opened these sessions. */
  conversationCostUsd: string;
  conversationIncompleteCallCount: number;
  /** Of those turns' calls, the ones nothing prices. */
  conversationUnknownPriceCallCount: number;
  /** Of these sessions' calls; no cost above holds any of them. */
  unknownPrice: UnknownPriceUsageRecord;
};

/** Totals and per-agent groups from one statement, so they add up. */
export type UsageOutcomesRecord = UsageOutcomeFiguresRecord & {
  readAt: Date;
  until: Date;
  /** Whether any session ever opened a pull request, whatever the filter. */
  pullRequestsEver: boolean;
  /** Largest cost first; a null id is the sessions without an agent. */
  groups: (UsageOutcomeFiguresRecord & {
    id: string | null;
    name: string | null;
  })[];
};

export type UsageAchievementsFilter = {
  period: { since: Date; until?: Date };
  /** Only sessions pinned to a release of this agent. */
  agentId?: string;
  /** Narrow the achievements, not the sessions. */
  typeId?: string;
  categoryId?: string;
  recentLimit: number;
  /** A recent achievement shows its session only in this owner, to this viewer. */
  ownerId: string;
  viewer: SessionViewer;
};

/** `achievementCount` is `auto` plus `confirmed`. */
export type UsageAchievementCountsRecord = {
  achievementCount: number;
  needsReviewCount: number;
};

/** The figures of GET /v1/usage/achievements from one snapshot. */
export type UsageAchievementsRecord = UsageAchievementCountsRecord & {
  readAt: Date;
  until: Date;
  sessionCount: number;
  sessionsWithAchievementCount: number;
  costUsd: string;
  incompleteTurnCount: number;
  rejectedCount: number;
  judgmentCount: number;
  judgeCalls: number;
  judgeCostUsd: string;
  /** Judge calls settled from an estimate: their usage never came back. */
  judgeEstimatedCalls: number;
  /** Every session's cost over `achievementCount`, to six places; null with none. */
  costPerAchievementUsd: string | null;
  /** Of these sessions' calls; `costUsd` holds none of them. */
  unknownPrice: UnknownPriceUsageRecord;
  byCategory: (UsageAchievementCountsRecord & { id: string; name: string })[];
  byType: (UsageAchievementCountsRecord & {
    id: string;
    key: string;
    name: string;
  })[];
  byRule: (UsageAchievementCountsRecord & {
    id: string;
    familyId: string;
    version: number;
    title: string;
    categoryId: string;
    categoryName: string;
    typeId: string;
    typeKey: string;
  })[];
  byAgent: {
    id: string | null;
    name: string | null;
    sessionCount: number;
    costUsd: string;
    achievementCount: number;
    costPerAchievementUsd: string | null;
    unknownPrice: UnknownPriceUsageRecord;
  }[];
  recent: UsageRecentAchievementRecord[];
};

/** A recent achievement of a session the viewer may read. */
export type UsageRecentAchievementRecord = {
  id: string;
  createdAt: Date;
  sessionId: string;
  sessionTitle: string | null;
  ruleId: string;
  ruleTitle: string;
  /** Null for a file nobody is given. */
  title: string | null;
  link: string;
  evidenceKind:
    | "github_pull_request"
    | "github_review"
    | "out_file"
    | "conversation";
  judge: "always" | "luna";
  reviewState: "auto" | "needs_review" | "confirmed" | "rejected";
  typeKey: string;
  typeName: string;
  agentId: string | null;
  agentName: string | null;
  sessionCostUsd: string;
  /** The session's achievements in force (`auto` and `confirmed`). */
  sessionAchievementCount: number;
  /**
   * A pull request row's merge, by what it did to the files, as its outcome
   * recorded it; null for any other row or one not recorded.
   */
  fileChanges: { added: number; modified: number; removed: number } | null;
};

/**
 * Conversation calls created in the period: settled cost alone, by call
 * class; `other` is a call with no class. Costs as the database prints them.
 */
export type UsageConversationCostRecord = {
  /** Every call but the released ones. */
  callCount: number;
  costUsd: string;
  /** Reserved, in flight, or resolved without a report. */
  incompleteCallCount: number;
  byClass: {
    judgmentUsd: string;
    turnUsd: string;
    summaryUsd: string;
    otherUsd: string;
  };
  /** By who started the call's chain (INITIATOR_ROOT_KINDS). */
  byRequester: {
    personUsd: string;
    agentUsd: string;
  };
  /** The calls nothing prices, whose cost none of the amounts holds. */
  unknownPriceCalls: {
    callCount: number;
    byClass: { judgment: number; turn: number; summary: number; other: number };
    byRequester: { person: number; agent: number };
  };
};

/** One requester's person-started calls; figures as above. */
export type UsagePersonRecord = {
  /** Null for a key no person made. */
  userId: string | null;
  label: string | null;
  callCount: number;
  costUsd: string;
  incompleteCallCount: number;
  /** The calls nothing prices: `costUsd` holds none of them. */
  unknownPriceCallCount: number;
};

/**
 * The person-started conversation calls of one workspace, or of one of its
 * agents, created in [since, until), largest cost first.
 */
export type UsagePeopleRecord = {
  until: Date;
  readAt: Date;
  people: UsagePersonRecord[];
  totals: Omit<UsagePersonRecord, "userId" | "label">;
};

export type UsageSessionsFilter = {
  period: { since: Date; until?: Date };
  limit: number;
  /** Only this owner's sessions that `viewer` may read, cost included. */
  ownerId: string;
  viewer: SessionViewer;
};

/** One session with what it cost over its whole life. */
export type UsageSessionRecord = {
  sessionId: string;
  /** Null for none, or withheld. */
  title: string | null;
  agent: { id: string; name: string } | null;
  /** It has an agent the session list does not name to the viewer either. */
  agentHidden: boolean;
  /** Null when no person started it. */
  createdBy: { userId: string; displayName: string } | null;
  createdAt: Date;
  costUsd: string;
  /** No turn without a reported cost, and no call without a price. */
  costComplete: boolean;
  providerTokens: number;
  runSeconds: number;
};

/** The time worker launches of one team's agents held a seat in one runtime. */
export type UsageSeatTimeRow = {
  team: { id: string; name: string } | null;
  runtime: WorkerRuntime;
  agentCount: number;
  seatSeconds: number;
};

export type UsageBreakdownFiguresRecord = {
  sessionCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  /** The 1-hour part of cacheCreationInputTokens. */
  cacheCreation1hInputTokens: number;
  /** As the database prints the numeric. */
  costUsd: string;
  /** The same sessions' calls of unknown price under the same key. */
  unknownPrice: UnknownPriceUsageRecord;
};

/**
 * The sessions created in [since, until) grouped by model, agent, person or
 * team, read in one statement. A null key is the sessions with none of it,
 * or the cost no metered call explains.
 */
export type UsageBreakdownRecord = {
  rows: (UsageBreakdownFiguresRecord & {
    key: string | null;
    label: string | null;
    /** Not by model. */
    conversation?: UsageConversationCostRecord;
  })[];
  /** `sessionCount` and `costUsd` are the summary's. */
  totals: UsageBreakdownFiguresRecord & {
    conversation?: UsageConversationCostRecord;
    sessionByRequester?: SessionByRequesterRecord;
  };
};

/**
 * One tool name's calls among tool_use events created in the period. A call
 * is timed only when its result is paired and both events carry a time.
 */
export type UsageToolRecord = {
  name: string;
  calls: number;
  failed: number;
  totalMs: number;
  /** 0 when no call of the tool was timed. */
  medianMs: number;
  maxMs: number;
  /** As an engine in the filter's sessions declared it; MCP tools only. */
  description?: string;
};

/**
 * The tool taking the most time in all, the one failing at the highest rate
 * and the one slowest per call (median), each among every tool called in the
 * period, ties to the first name. A kind no tool qualifies for (no time, no
 * failure) is left out.
 */
export type UsageToolFindingRecord = Omit<UsageToolRecord, "description"> & {
  kind: "most_time" | "fails_often" | "slowest";
};

export type UsageToolsFilter = {
  period: { since: Date; until?: Date };
  /** Only sessions pinned to a release of this agent. */
  agentId?: string;
};

/** One call of a tool, in a session the viewer may read. */
export type UsageToolCallRecord = {
  /** Its `tool_use` event, which leads to the model call that asked for it. */
  useEventId: number;
  sessionId: string;
  title: string | null;
  agent: string | null;
  /** The session runs an agent the viewer is not told of; `agent` is null. */
  agentHidden: boolean;
  occurredAt: Date;
  durationMs: number | null;
  outcome: "ok" | "failed" | "unknown";
};

export type UsageToolCallsFilter = UsageToolsFilter & {
  name: string;
  sort: "recent" | "slowest";
  /** Only the calls that ended so; every call without it. */
  outcome?: UsageToolCallRecord["outcome"];
  limit: number;
  /** Opaque; a malformed one is InvalidCursorError. */
  cursor?: string;
  /** A session shows its id and title only in this owner, to this viewer. */
  ownerId: string;
  viewer: SessionViewer;
};

/** The usage reads, and the limits' reads the same store answers. */
export interface UsageReader extends LimitsReader {
  /** Whether the workspace has this agent, archived or not. */
  agentExists(ownerId: string, agentId: string): Promise<boolean>;
  /**
   * Of the named agents, those of the workspace and not deleted, each with
   * what its sessions created at or after `since` and its conversation calls
   * made since then cost, in millionths of a dollar (0 with none). With
   * `spans`, only the agents they name, and what was made in one of them.
   */
  agentCosts(
    ownerId: string,
    agentIds: readonly string[],
    since: Date,
    spans?: readonly AgentUsageSpan[],
  ): Promise<ReadonlyMap<string, number>>;
  /**
   * What the person reads of the usage of each agent of the workspace: all of
   * it for one a team of theirs always managed. An agent they read nothing of
   * has no span. Read now, never kept.
   */
  agentSpans(ownerId: string, userId: string): Promise<AgentUsageSpan[]>;
  /** The owner's agents a session list would not name to the viewer. */
  agentsHiddenFrom(
    ownerId: string,
    viewer: SessionViewer,
  ): Promise<readonly string[]>;
  /** null when the session is not visible to the owner. */
  sessionUsage(
    ownerId: string,
    sessionId: string,
  ): Promise<SessionUsageRecord | null>;
  /** Whether `viewer`, who may see the session, is told what it cost. */
  sessionCostSeen(
    sessionId: string,
    viewer: SessionViewerIdentity,
  ): Promise<boolean>;
  usageSummary(
    filter: UsageTotalsFilter,
    period: { since: Date; until?: Date },
  ): Promise<UsageSummaryRecord>;
  /**
   * Of one session, or of the sessions `usageSummary` picks for the period:
   * pass the summary's own `until`, so both read the same sessions.
   */
  unknownPriceUsage(
    of:
      | { sessionId: string }
      | { filter: UsageTotalsFilter; period: { since: Date; until: Date } },
  ): Promise<UnknownPriceUsageRecord>;
  /** Of the same sessions unknownPriceUsage reads, see AdminZeroedUsageRecord. */
  adminZeroedUsage(
    of:
      | { sessionId: string }
      | { filter: UsageTotalsFilter; period: { since: Date; until: Date } },
  ): Promise<AdminZeroedUsageRecord>;
  usageOutcomes(
    filter: UsageTotalsFilter,
    period: { since: Date; until?: Date },
  ): Promise<UsageOutcomesRecord>;
  usageAchievements(
    filter: UsageTotalsFilter,
    achievements: UsageAchievementsFilter,
  ): Promise<UsageAchievementsRecord>;
  /** Largest cost first. */
  usageSummaryGroups(
    filter: UsageSummaryFilter,
    period: { since: Date; until?: Date },
    by: "agent" | "user",
  ): Promise<UsageSummaryGroupsRecord>;
  usageSeries(
    filter: UsageSummaryFilter,
    period: { since: Date; until?: Date },
    unit: UsageSeriesUnit,
    split?: UsageSeriesSplit,
  ): Promise<UsageSeriesRecord>;
  usageBreakdown(
    filter: UsageSummaryFilter,
    period: { since: Date; until?: Date },
    by: UsageBreakdownBy,
  ): Promise<UsageBreakdownRecord>;
  usagePeople(
    reach: UsageNarrow,
    period: { since: Date; until?: Date },
  ): Promise<UsagePeopleRecord>;
  /**
   * The seats the owner's sessions held within [since, until), each cut at
   * the period's ends; most time first.
   */
  usageSeatTime(
    reach: UsageNarrow,
    period: { since: Date; until?: Date },
  ): Promise<{ until: Date; readAt: Date; rows: UsageSeatTimeRow[] }>;
  /**
   * The sessions created within [since, until) that cost the most, largest
   * cost first, at most `limit` of them. One with no cost is not listed.
   */
  usageSessions(
    filter: UsageSummaryFilter,
    options: UsageSessionsFilter,
  ): Promise<{ until: Date; readAt: Date; sessions: UsageSessionRecord[] }>;
  /** The most-called tools first, at most `limit` of them. */
  usageTools(
    filter: UsageSummaryFilter,
    tools: UsageToolsFilter,
    limit: number,
  ): Promise<UsageToolRecord[]>;
  /** In the order most_time, fails_often, slowest. */
  usageToolFindings(
    filter: UsageSummaryFilter,
    tools: UsageToolsFilter,
  ): Promise<UsageToolFindingRecord[]>;
  /**
   * The owner's sessions holding an execution slot that `viewer` may read,
   * the slot held longest first.
   */
  seatSessions(
    ownerId: string,
    viewer: SessionViewer,
  ): Promise<SeatSessionRecord[]>;
  usageToolCalls(
    filter: UsageSummaryFilter,
    calls: UsageToolCallsFilter,
  ): Promise<{ calls: UsageToolCallRecord[]; nextCursor: string | null }>;
  /**
   * Every UTC date the period touches, oldest first, zeros included; without
   * `name`, every tool's calls summed.
   */
  usageToolDays(
    filter: UsageSummaryFilter,
    tools: UsageToolsFilter & { name?: string },
  ): Promise<{ date: string; calls: number; failed: number }[]>;
  /** As usageToolDays, per UTC hour of a period of a day at most. */
  usageToolHours(
    filter: UsageSummaryFilter,
    tools: {
      period: { since: Date; until: Date };
      agentId?: string;
      name?: string;
    },
  ): Promise<{ since: Date; calls: number; failed: number }[]>;
}
