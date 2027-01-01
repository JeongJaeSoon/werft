import {
  INITIATOR_ROOT_KINDS,
  INITIATOR_VALUES,
  TERMINAL_TURN_STATUS_VALUES,
} from "@werft-ai/contracts";
import {
  IN_FLIGHT_STATUSES,
  type UsageAchievementCountsRecord,
  type UsageAchievementsFilter,
  type UsageAchievementsRecord,
  type UsageConversationCostRecord,
  type UsageOutcomeFiguresRecord,
  type UsagePeopleRecord,
  type UsageReader,
  type UsageSummaryFilter,
  type UsageTotalsFilter,
} from "@werft-ai/platform";
import { and, eq, inArray, not, type SQL, sql } from "drizzle-orm";
import {
  agentSpans,
  agentsHiddenFrom,
  sessionCostSeenBy,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { servedTitle, turnsOpening } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  achievementCategories,
  achievementJudgments,
  achievementJudgmentUsage,
  achievementRules,
  achievementTypes,
  agentReleases,
  agents,
  checkpointOutputObjects,
  checkpointOutputTotals,
  checkpoints,
  conversationCalls,
  memberTeams,
  providerUsage,
  sessionAchievements,
  sessionEventArchives,
  sessionModelUsage,
  sessionOutcomes,
  sessions,
  storageUsage,
  turns,
  users,
  workerLaunches,
} from "../schema.ts";
import {
  achievementTitle,
  executionQueueFlow,
  holdsExecutionSlot,
  INSTALLATION_STORAGE_SCOPE,
  installationSessionCounts,
  lineCounts,
  seatSessions,
  sessionCleanedUp,
  sessionPart,
  toolCallDays,
  toolCallFindings,
  toolCallHours,
  toolCallPage,
  toolCallTotals,
  toolDescriptionsOf,
} from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";
import { withoutWithheldNames } from "../surface/index.ts";
import { mentionsWaitingLate } from "../surface/ports/mentions-waiting.ts";
import { adminZeroedUsageIn } from "./admin-zeroed-usage.ts";
import { agentCostsOf } from "./agent-costs.ts";
import { pairTokenSums } from "./cache-hour-writes.ts";
import { readCostliestSessions } from "./costliest-sessions.ts";
import { executeWithoutJit, readSnapshot } from "./execute-without-jit.ts";
import { readProviderLineAgentWaits } from "./metrics-reader.ts";
import {
  type RecentAchievementRow,
  recentAchievement,
} from "./recent-achievements.ts";
import { seriesBuckets } from "./series-buckets.ts";
import {
  costReported,
  incomplete,
  neverRan,
  personStarted,
  type RequesterTotals,
  ran,
  readRequesterTotals,
  requesterOf,
  requesterSplit,
} from "./session-figures.ts";
import {
  talkCost,
  talkFrom,
  talkIncomplete,
  talkUnpriced,
} from "./talk-cost.ts";
import {
  type BreakdownFiguresRow,
  breakdownByModel,
  figuresOf,
  type UnknownPriceBucketRow,
  type UnknownPriceGroupRow,
  unknownPriceByBucket,
  unknownPriceByKey,
  unknownPriceOf,
  unknownPriceOfBucket,
  unknownPriceTalkByBucket,
} from "./usage-breakdown.ts";
import {
  agentKey,
  callNarrowed,
  periodBounds,
  talkedBy,
  teamThen,
} from "./usage-filter.ts";
import { type UsageParts, usageParts } from "./usage-parts.ts";
import { readSeatTime } from "./usage-seat-time.ts";
import {
  type SeriesTopRow,
  seriesPart,
  seriesTop,
} from "./usage-series-top.ts";

// An open period ends at the read, and never before it starts.
const untilOf = (period: { since: Date; until?: Date }) =>
  period.until ?? new Date(Math.max(Date.now(), period.since.getTime()));

const ofAgent = sql`LEFT JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}`;

// The provider calls of one session, or of the sessions created in a period.
function callsOf(
  of:
    | { sessionId: string }
    | { filter: UsageTotalsFilter; period: { since: Date; until: Date } },
): SQL {
  if ("sessionId" in of) return eq(providerUsage.sessionId, of.sessionId);
  const parts = usageParts(of.filter, periodBounds(of.period));
  return sql`EXISTS (SELECT 1 FROM ${parts.sessions} WHERE ${parts.call})`;
}

// Each split of a conversation's cost is one FILTER list over the calls.
const TALK_BY_CLASS = [
  ["judgment", sql`${conversationCalls.callClass} = 'm1'`],
  ["turn", sql`${conversationCalls.callClass} = 'm2'`],
  ["summary", sql`${conversationCalls.callClass} = 'summary'`],
  ["other", sql`${conversationCalls.callClass} IS NULL`],
] as const;

const rootKindIn = (kinds: readonly string[]) =>
  sql`${conversationCalls.rootKind} IN (${sql.join(
    kinds.map((kind) => sql`${kind}`),
    sql`, `,
  )})`;

// Who started the call's chain, on the split the turn list filters by; every
// root kind is on one side, so the sides add up to the cost.
const TALK_BY_REQUESTER = INITIATOR_VALUES.map(
  (side) => [side, rootKindIn(INITIATOR_ROOT_KINDS[side])] as const,
);

const TALK_SPLITS = [...TALK_BY_CLASS, ...TALK_BY_REQUESTER];

const talkFigures = sql.join(
  [
    sql`count(*) AS call_count`,
    sql`coalesce(sum(${talkCost}), 0) AS cost_usd`,
    sql`count(*) FILTER (WHERE ${talkIncomplete}) AS incomplete`,
    sql`count(*) FILTER (WHERE ${talkUnpriced}) AS unpriced`,
    ...TALK_SPLITS.flatMap(([name, where]) => [
      sql`coalesce(sum(${talkCost}) FILTER (WHERE ${where}), 0) AS ${sql.raw(`${name}_usd`)}`,
      sql`count(*) FILTER (WHERE ${where} AND ${talkUnpriced}) AS ${sql.raw(`${name}_unpriced`)}`,
    ]),
  ],
  sql`, `,
);

function talkInPeriod(filter: UsageSummaryFilter, since: SQL, until: SQL) {
  return sql`${conversationCalls.createdAt} >= ${since}
    AND ${conversationCalls.createdAt} < ${until}
    AND ${conversationCalls.state} <> 'released'
    AND ${talkedBy(filter)}`;
}

type TalkSplit = (typeof TALK_SPLITS)[number][0];

type TalkColumns = {
  talk_call_count: number;
  talk_cost_usd: string;
  talk_incomplete: number;
  talk_unpriced: number;
} & Record<`talk_${TalkSplit}_usd`, string> &
  Record<`talk_${TalkSplit}_unpriced`, number>;

const talkSelect = sql.join(
  [
    sql`coalesce(talk.call_count, 0)::int AS talk_call_count`,
    sql`coalesce(talk.cost_usd, 0)::text AS talk_cost_usd`,
    sql`coalesce(talk.incomplete, 0)::int AS talk_incomplete`,
    sql`coalesce(talk.unpriced, 0)::int AS talk_unpriced`,
    ...TALK_SPLITS.flatMap(([name]) => [
      sql`coalesce(talk.${sql.raw(`${name}_usd`)}, 0)::text AS ${sql.raw(`talk_${name}_usd`)}`,
      sql`coalesce(talk.${sql.raw(`${name}_unpriced`)}, 0)::int AS ${sql.raw(`talk_${name}_unpriced`)}`,
    ]),
  ],
  sql`, `,
);

function talkOf(row: TalkColumns): UsageConversationCostRecord {
  return {
    callCount: row.talk_call_count,
    costUsd: row.talk_cost_usd,
    incompleteCallCount: row.talk_incomplete,
    byClass: {
      judgmentUsd: row.talk_judgment_usd,
      turnUsd: row.talk_turn_usd,
      summaryUsd: row.talk_summary_usd,
      otherUsd: row.talk_other_usd,
    },
    byRequester: {
      personUsd: row.talk_person_usd,
      agentUsd: row.talk_agent_usd,
    },
    unknownPriceCalls: {
      callCount: row.talk_unpriced,
      byClass: {
        judgment: row.talk_judgment_unpriced,
        turn: row.talk_turn_unpriced,
        summary: row.talk_summary_unpriced,
        other: row.talk_other_unpriced,
      },
      byRequester: {
        person: row.talk_person_unpriced,
        agent: row.talk_agent_unpriced,
      },
    },
  };
}

type BreakdownRow = Partial<TalkColumns> & BreakdownFiguresRow;

// What a row counts under, read alike from the sessions, the rollup and the
// conversation calls: the agent, the person who started the session or
// asked for the call, or the team that managed the agent when the money was
// spent or the call was made.
function breakdownKeys(
  filter: UsageSummaryFilter,
  by: "agent" | "user" | "team",
) {
  return {
    agent: {
      session: agentKey(filter, sql`${agentReleases.agentId}`),
      sessionNamed: ofAgent,
      pair: agentKey(filter, sql`${sessionModelUsage.agentId}`),
      pairNamed: sql``,
      talk: agentKey(filter, sql`${conversationCalls.agentId}`),
      talkFrom,
      label: sql`${agents.name}`,
      named: sql`LEFT JOIN ${agents} ON ${agents.id} = keyed.group_key`,
    },
    user: {
      session: sql`${sessions.createdByUserId}`,
      sessionNamed: sql``,
      pair: sql`${sessions.createdByUserId}`,
      pairNamed: sql`JOIN ${sessions} ON ${sessions.id} = ${sessionModelUsage.sessionId}`,
      talk: sql`${conversationCalls.requesterUserId}`,
      talkFrom,
      label: sql`${users.displayName}`,
      named: sql`LEFT JOIN ${users} ON ${users.id} = keyed.group_key`,
    },
    team: {
      session: sessionPart.teamId,
      sessionNamed: sql``,
      pair: sql`part_team_id`,
      pairNamed: sql``,
      talk: sql`tp.team_id`,
      talkFrom: sql`${talkFrom} ${teamThen(sql`${conversationCalls.agentId}`, sql`${conversationCalls.createdAt}`)}`,
      label: sql`${memberTeams.name}`,
      named: sql`LEFT JOIN ${memberTeams} ON ${memberTeams.id} = keyed.group_key`,
    },
  }[by];
}

// Each session under one key; the total row is the GROUPING SETS () one.
// Counts and cost come from the sessions, tokens from the rollup, and the
// conversation calls beside them from their own rows, so a key with calls
// and no session still has a row.
function breakdownByKey(
  filter: UsageSummaryFilter,
  by: "agent" | "user" | "team",
  parts: UsageParts,
  talk: SQL,
) {
  const key = breakdownKeys(filter, by);
  return sql`
    WITH counted AS (
      SELECT ${key.session} AS group_key,
             grouping(${key.session}) = 1 AS total,
             count(*) FILTER (WHERE ${sessionPart.made}) AS session_count,
             sum(${sessionPart.costUsd}) AS cost_usd
      FROM ${parts.sessions} ${key.sessionNamed}
      WHERE ${sessionPart.used}
      GROUP BY GROUPING SETS ((${key.session}), ())
    ),
    tokens AS (
      SELECT ${key.pair} AS group_key,
             grouping(${key.pair}) = 1 AS total, ${pairTokenSums}
      FROM ${parts.pairs} ${key.pairNamed}
      GROUP BY GROUPING SETS ((${key.pair}), ())
    ),
    talk AS (
      SELECT ${key.talk} AS group_key,
             grouping(${key.talk}) = 1 AS total, ${talkFigures}
      FROM ${key.talkFrom}
      WHERE ${talk}
      GROUP BY GROUPING SETS ((${key.talk}), ())
    ),
    keyed AS (
      SELECT group_key, total FROM counted
      UNION
      SELECT group_key, total FROM talk
    )
    SELECT keyed.group_key::text AS key, ${key.label} AS label, keyed.total,
           coalesce(counted.session_count, 0)::int AS session_count,
           coalesce(tokens.input_tokens, 0) AS input_tokens,
           coalesce(tokens.output_tokens, 0) AS output_tokens,
           coalesce(tokens.cache_read_input_tokens, 0) AS cache_read_input_tokens,
           coalesce(tokens.cache_creation_input_tokens, 0) AS cache_creation_input_tokens,
           coalesce(tokens.cache_creation_1h_input_tokens, 0) AS cache_creation_1h_input_tokens,
           coalesce(counted.cost_usd, 0)::text AS cost_usd,
           ${talkSelect}
    FROM keyed
    LEFT JOIN counted ON counted.total = keyed.total
      AND counted.group_key IS NOT DISTINCT FROM keyed.group_key
    LEFT JOIN tokens ON tokens.total = keyed.total
      AND tokens.group_key IS NOT DISTINCT FROM keyed.group_key
    LEFT JOIN talk ON talk.total = keyed.total
      AND talk.group_key IS NOT DISTINCT FROM keyed.group_key
    ${key.named}
    ORDER BY coalesce(counted.cost_usd, 0) + coalesce(talk.cost_usd, 0) DESC,
             key NULLS LAST`;
}

// The summary's figures per agent or holding user, with
// the totals summed over the groups by window in the same statement. Run
// time is floored on the running total as the series does, so the groups
// add up to the totals' one floor. The one-row `one` keeps the totals when
// no session falls in the period.
function summaryGroups(
  filter: UsageSummaryFilter,
  parts: UsageParts,
  until: SQL,
  by: "agent" | "user",
) {
  const grouping = {
    agent: {
      key: agentKey(filter, sql`${agentReleases.agentId}`),
      keyed: ofAgent,
      name: sql`${agents.name}`,
      named: sql`LEFT JOIN ${agents} ON ${agents.id}::text = grouped.key`,
    },
    user: {
      key: sql`${sessions.createdByUserId}`,
      keyed: sql``,
      name: sql`${users.displayName}`,
      named: sql`LEFT JOIN ${users} ON ${users.id}::text = grouped.key`,
    },
  }[by];
  return sql`
    WITH picked AS (
      SELECT ${sessions.id} AS id, ${sessionPart.costUsd} AS cost_usd,
             ${sessionPart.providerTokens} AS provider_tokens, ${grouping.key}::text AS key,
             ${personStarted} AS person, ${sessionPart.made} AS made,
             ${sessionPart.used} AS used, ${sessionPart.since} AS part_since, ${sessionPart.until} AS part_until
      FROM ${parts.sessions} ${grouping.keyed}
    ),
    per_key AS (
      SELECT key, count(*) FILTER (WHERE made) AS session_count, sum(cost_usd) AS cost_usd,
             sum(provider_tokens) AS provider_tokens,
             sum(cost_usd) FILTER (WHERE person) AS person_usd,
             sum(cost_usd) FILTER (WHERE NOT person) AS agent_usd,
             bool_or(used) AS used
      FROM picked
      GROUP BY key
    ),
    turn_key AS (
      SELECT picked.key,
             count(*) FILTER (WHERE ${incomplete}) AS incomplete,
             sum(${parts.seconds("picked")}) FILTER (WHERE ${ran}) AS seconds
      FROM picked
      JOIN ${turns} ON ${turns.sessionId} = picked.id AND ${parts.turn("picked")}
      GROUP BY picked.key
    ),
    grouped AS (
      SELECT per_key.key, per_key.session_count, per_key.cost_usd, per_key.provider_tokens,
             per_key.person_usd, per_key.agent_usd,
             coalesce(turn_key.incomplete, 0) AS incomplete,
             coalesce(turn_key.seconds, 0) AS seconds
      FROM per_key
      LEFT JOIN turn_key ON turn_key.key IS NOT DISTINCT FROM per_key.key
      WHERE per_key.used OR turn_key.incomplete IS NOT NULL
    )
    SELECT now() AS read_at, ${until} AS until,
           grouped.key, ${grouping.name} AS name,
           grouped.session_count::int AS session_count,
           grouped.cost_usd::text AS cost_usd,
           grouped.incomplete::int AS incomplete,
           (floor(sum(grouped.seconds) OVER running)
             - floor(sum(grouped.seconds) OVER running - grouped.seconds))::bigint AS run_seconds,
           coalesce(sum(grouped.session_count) OVER (), 0)::int AS total_session_count,
           coalesce(sum(grouped.cost_usd) OVER (), 0)::text AS total_cost_usd,
           coalesce(sum(grouped.person_usd) OVER (), 0)::text AS total_person_usd,
           coalesce(sum(grouped.agent_usd) OVER (), 0)::text AS total_agent_usd,
           coalesce(sum(grouped.provider_tokens) OVER (), 0)::bigint AS total_provider_tokens,
           coalesce(sum(grouped.incomplete) OVER (), 0)::int AS total_incomplete,
           coalesce(floor(sum(grouped.seconds) OVER ()), 0)::bigint AS total_run_seconds
    FROM (SELECT 1) AS one
    LEFT JOIN grouped ON TRUE
    ${grouping.named}
    WINDOW running AS (ORDER BY grouped.key NULLS LAST ROWS UNBOUNDED PRECEDING)
    ORDER BY grouped.cost_usd DESC, grouped.key NULLS LAST`;
}

type SummaryGroupRow = RequesterTotals & {
  read_at: Date | string;
  until: Date | string;
  key: string | null;
  name: string | null;
  // null on the lone `one` row of an empty period.
  session_count: number | null;
  cost_usd: string | null;
  incomplete: number | null;
  run_seconds: number | string | null;
  total_session_count: number;
  total_cost_usd: string;
  total_provider_tokens: number | string;
  total_incomplete: number;
  total_run_seconds: number | string;
};

type OutcomeRow = {
  read_at: Date | string;
  until: Date | string;
  key: string | null;
  name: string | null;
  total: boolean;
  session_count: number;
  cost_usd: string;
  token_count: number | string;
  incomplete: number;
  sessions_with_pr: number;
  sessions_with_merged_pr: number;
  pr_count: number;
  merged_pr_count: number;
  closed_pr_count: number;
  merged_pr_file_changes: UsageOutcomeFiguresRecord["mergedPrFileChanges"];
  cost_of_merged_sessions_usd: string;
  cost_per_merged_pr_usd: string | null;
  pull_requests_ever: boolean;
  conversation_cost_usd: string;
  conversation_incomplete: number;
  conversation_unpriced: number;
};

type AchievementTotalsRow = {
  read_at: Date | string;
  until: Date | string;
  key: string | null;
  name: string | null;
  total: boolean;
  session_count: number;
  cost_usd: string;
  incomplete: number;
  sessions_with: number;
  counted: number;
  waiting: number;
  rejected: number;
  judgments: number;
  calls: number;
  judge_cost_usd: string;
  estimated_calls: number;
  cost_per_achievement_usd: string | null;
};

type AchievementRuleRow = {
  id: string;
  family_id: string;
  version: number;
  title: string;
  category_id: string;
  category_name: string;
  type_id: string;
  type_key: string;
  type_name: string;
  counted: number;
  waiting: number;
};

// The turns of each part `s` that keep its cost incomplete.
const incompleteOf = (parts: UsageParts) => sql`
        t AS (
          SELECT s.id AS session_id, s.part_since, count(*) AS incomplete
          FROM s
          JOIN ${turns} ON ${turns.sessionId} = s.id AND ${parts.turn("s")}
          WHERE ${incomplete}
          GROUP BY 1, 2
        )`;

const COUNTED = sql`a.review_state IN ('auto', 'confirmed')`;

/**
 * The three statements read one snapshot, so the totals, the groups and the
 * recent rows agree. Sessions are counted before the achievements join them,
 * so a session's cost adds once however many it has.
 */
async function usageAchievements(
  db: Database,
  filter: UsageTotalsFilter,
  options: UsageAchievementsFilter,
): Promise<UsageAchievementsRecord> {
  const { since, until } = periodBounds(options.period);
  const parts = usageParts(filter, { since, until });
  // An achievement, as its session, is of the part the session was made in.
  const picked = sql`
    s AS (
      SELECT ${sessions.id} AS id, ${agentKey(filter, sql`${agentReleases.agentId}`)} AS agent_id,
             ${sessionPart.costUsd} AS cost_usd, ${sessions.preview} AS preview,
             ${sessionPart.made} AS made, ${sessionPart.used} AS used,
             ${sessionPart.since} AS part_since, ${sessionPart.until} AS part_until
      FROM ${parts.sessions} ${ofAgent}
      WHERE ${options.agentId === undefined ? sql`TRUE` : sql`${agentReleases.agentId} = ${options.agentId}::uuid`}
    ),
    a AS (
      SELECT sa.*, r.category_id
      FROM ${sessionAchievements} sa
      JOIN ${achievementRules} r ON r.id = sa.rule_id
      WHERE sa.session_id IN (SELECT id FROM s WHERE made) AND sa.superseded_at IS NULL
        AND ${options.typeId === undefined ? sql`TRUE` : sql`sa.type_id = ${options.typeId}::uuid`}
        AND ${options.categoryId === undefined ? sql`TRUE` : sql`r.category_id = ${options.categoryId}::uuid`}
    )`;
  return db.transaction(
    async (tx) => {
      const run = async <Row>(query: SQL) =>
        rowsOf<Row>(await tx.execute(query));
      const totals = await run<AchievementTotalsRow>(sql`
        WITH ${picked},
        per AS (
          SELECT a.session_id,
                 count(*) FILTER (WHERE ${COUNTED}) AS counted,
                 count(*) FILTER (WHERE a.review_state = 'needs_review') AS waiting,
                 count(*) FILTER (WHERE a.review_state = 'rejected') AS rejected
          FROM a
          GROUP BY a.session_id
        ),
        ${incompleteOf(parts)},
        j AS (
          SELECT ${achievementJudgments.sessionId} AS session_id,
                 count(*) FILTER (WHERE ${achievementJudgments.calls} > 0) AS judgments,
                 sum(${achievementJudgments.calls}) AS calls,
                 sum(${achievementJudgments.costUsd}) AS cost_usd,
                 sum(${achievementJudgments.estimatedCalls}) AS estimated_calls
          FROM ${achievementJudgments}
          WHERE ${achievementJudgments.sessionId} IN (SELECT id FROM s)
          GROUP BY ${achievementJudgments.sessionId}
        ),
        -- The judge's calls of a later part, and of the first those to take
        -- from it: they are told one by one, what no call explains is not.
        later AS (${
          parts.cut
            ? sql`
          SELECT s.id AS session_id, s.part_since, count(*) AS calls,
                 sum(${achievementJudgmentUsage.costUsd}) AS cost_usd
          FROM s
          JOIN ${achievementJudgments} ON ${achievementJudgments.sessionId} = s.id
          JOIN ${achievementJudgmentUsage} ON ${achievementJudgmentUsage.judgmentId} = ${achievementJudgments.id}
            AND ${achievementJudgmentUsage.workspaceId} = ${achievementJudgments.workspaceId}
            AND CASE WHEN s.made THEN ${achievementJudgmentUsage.createdAt} >= s.part_until
              ELSE ${achievementJudgmentUsage.createdAt} >= s.part_since
                AND ${achievementJudgmentUsage.createdAt} < s.part_until END
          GROUP BY 1, 2`
            : sql`SELECT NULL::uuid AS session_id, NULL::timestamptz AS part_since,
          0 AS calls, 0 AS cost_usd WHERE false`
        }),
        judged AS (
          SELECT s.id AS session_id, s.part_since,
                 CASE WHEN s.made THEN j.judgments ELSE 0 END AS judgments,
                 CASE WHEN s.made THEN j.estimated_calls ELSE 0 END AS estimated_calls,
                 CASE WHEN s.made THEN j.calls - coalesce(later.calls, 0) ELSE later.calls END AS calls,
                 CASE WHEN s.made THEN j.cost_usd - coalesce(later.cost_usd, 0) ELSE later.cost_usd END AS cost_usd
          FROM s
          JOIN j ON j.session_id = s.id
          LEFT JOIN later ON later.session_id = s.id AND later.part_since = s.part_since
        ),
        g AS (
          SELECT s.agent_id, grouping(s.agent_id) = 1 AS total,
                 count(s.id) FILTER (WHERE s.made AND NOT s.preview)::int AS session_count,
                 coalesce(sum(s.cost_usd), 0) AS cost_usd,
                 coalesce(sum(t.incomplete), 0)::int AS incomplete,
                 (count(*) FILTER (WHERE per.counted > 0 AND NOT s.preview))::int AS sessions_with,
                 coalesce(sum(per.counted), 0)::int AS counted,
                 coalesce(sum(per.waiting), 0)::int AS waiting,
                 coalesce(sum(per.rejected), 0)::int AS rejected,
                 coalesce(sum(judged.judgments), 0)::int AS judgments,
                 coalesce(sum(judged.calls), 0)::int AS calls,
                 coalesce(sum(judged.cost_usd), 0) AS judge_cost_usd,
                 coalesce(sum(judged.estimated_calls), 0)::int AS estimated_calls
          FROM s
          LEFT JOIN per ON per.session_id = s.id AND s.made
          LEFT JOIN t ON t.session_id = s.id AND t.part_since = s.part_since
          LEFT JOIN judged ON judged.session_id = s.id AND judged.part_since = s.part_since
          GROUP BY GROUPING SETS ((s.agent_id), ())
          HAVING grouping(s.agent_id) = 1 OR bool_or(s.used)
            OR sum(t.incomplete) > 0 OR sum(judged.calls) > 0
        )
        SELECT now() AS read_at, ${until} AS until, g.agent_id::text AS key,
               ${agents.name} AS name, g.total, g.session_count,
               g.cost_usd::text AS cost_usd, g.incomplete, g.sessions_with,
               g.counted, g.waiting, g.rejected, g.judgments, g.calls,
               g.judge_cost_usd::text AS judge_cost_usd, g.estimated_calls,
               CASE WHEN g.counted > 0
                 THEN round(g.cost_usd / g.counted, 6)::text END AS cost_per_achievement_usd
        FROM g
        LEFT JOIN ${agents} ON ${agents.id} = g.agent_id
        ORDER BY g.total DESC, g.counted DESC, g.cost_usd DESC, key NULLS LAST`);
      const rules = await run<AchievementRuleRow>(sql`
        WITH ${picked}
        SELECT r.id, r.family_id, r.version, r.title, r.category_id,
               c.name AS category_name, r.type_id, ty.key AS type_key,
               ty.name AS type_name,
               (count(*) FILTER (WHERE ${COUNTED}))::int AS counted,
               (count(*) FILTER (WHERE a.review_state = 'needs_review'))::int AS waiting
        FROM a
        JOIN ${achievementRules} r ON r.id = a.rule_id
        JOIN ${achievementCategories} c ON c.id = r.category_id
        JOIN ${achievementTypes} ty ON ty.id = r.type_id
        GROUP BY r.id, c.id, ty.id
        HAVING count(*) FILTER (WHERE a.review_state <> 'rejected') > 0
        ORDER BY c.position, c.name, c.id, counted DESC, r.title, r.version DESC`);
      // A family is one row under its latest version, whose category, title
      // and type it shows, with what every version counted.
      const families = await run<AchievementRuleRow>(sql`
        WITH ${picked},
        f AS (
          SELECT r.family_id,
                 (count(*) FILTER (WHERE ${COUNTED}))::int AS counted,
                 (count(*) FILTER (WHERE a.review_state = 'needs_review'))::int AS waiting
          FROM a
          JOIN ${achievementRules} r ON r.id = a.rule_id
          GROUP BY r.family_id
          HAVING count(*) FILTER (WHERE a.review_state <> 'rejected') > 0
        )
        SELECT l.id, f.family_id, l.version, l.title, l.category_id,
               c.name AS category_name, l.type_id, ty.key AS type_key,
               ty.name AS type_name, f.counted, f.waiting
        FROM f
        CROSS JOIN LATERAL (
          SELECT * FROM ${achievementRules} r
          WHERE r.family_id = f.family_id
          ORDER BY r.version DESC LIMIT 1
        ) l
        JOIN ${achievementCategories} c ON c.id = l.category_id
        JOIN ${achievementTypes} ty ON ty.id = l.type_id
        ORDER BY c.position, c.name, c.id, f.counted DESC, l.title`);
      // A session the viewer cannot see, or the cleanup of unused sessions
      // hid, counts in the totals above and has no row here.
      const recent = await run<RecentAchievementRow>(sql`
        WITH ${picked}
        SELECT a.id, a.created_at, a.session_id,
               ${servedTitle("ss", { db, viewer: options.viewer })} AS session_title,
               a.rule_id, r.title AS rule_title,
               ${achievementTitle(db, options.viewer, "ss", { title: sql`a.title`, evidenceKind: sql`a.evidence_kind`, ruleTitle: sql`r.title` })} AS title,
               a.link, a.evidence_kind, a.judge, a.review_state,
               ty.key AS type_key, ty.name AS type_name,
               s.agent_id, ag.name AS agent_name,
               (SELECT sum(own.cost_usd) FROM s own WHERE own.id = s.id)::text AS session_cost_usd,
               (SELECT count(*) FROM a c
                WHERE c.session_id = a.session_id
                  AND c.review_state IN ('auto', 'confirmed'))::int AS session_achievement_count,
               CASE WHEN o.files_added IS NOT NULL AND o.files_modified IS NOT NULL AND o.files_removed IS NOT NULL
                 THEN jsonb_build_object('added', o.files_added, 'modified', o.files_modified, 'removed', o.files_removed)
               END AS file_changes
        FROM a
        LEFT JOIN ${sessionOutcomes} o ON a.evidence_kind = 'github_pull_request'
          AND o.session_id = a.session_id AND o.id::text = a.evidence_id
        JOIN ${achievementRules} r ON r.id = a.rule_id
        JOIN ${achievementTypes} ty ON ty.id = a.type_id
        JOIN s ON s.id = a.session_id AND s.made
        JOIN ${sessions} ss ON ss.id = a.session_id
        LEFT JOIN ${agents} ag ON ag.id = s.agent_id
        WHERE EXISTS (
          SELECT 1 FROM ${sessions}
          WHERE ${sessions.id} = a.session_id AND ${sessions.ownerId} = ${options.ownerId}
            AND ${sessionVisibleTo(db, options.viewer)}
            AND NOT ${sessionCleanedUp(sql`a.session_id`)}
        )
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT ${options.recentLimit}`);
      const unknown = await run<UnknownPriceGroupRow>(
        unknownPriceByKey(filter, parts, "agent", options.agentId),
      );
      const total = totals.find((row) => row.total);
      if (!total) throw new Error("usage achievements read returned no total");
      return {
        readAt: new Date(total.read_at),
        until: new Date(total.until),
        sessionCount: total.session_count,
        sessionsWithAchievementCount: total.sessions_with,
        costUsd: total.cost_usd,
        incompleteTurnCount: total.incomplete,
        achievementCount: total.counted,
        needsReviewCount: total.waiting,
        rejectedCount: total.rejected,
        judgmentCount: total.judgments,
        judgeCalls: total.calls,
        judgeCostUsd: total.judge_cost_usd,
        judgeEstimatedCalls: total.estimated_calls,
        costPerAchievementUsd: total.cost_per_achievement_usd,
        unknownPrice: unknownPriceOf(total, unknown),
        byCategory: groupRules(rules, (row) => row.category_id).map(
          ([row, counts]) => ({
            id: row.category_id,
            name: row.category_name,
            ...counts,
          }),
        ),
        byType: groupRules(rules, (row) => row.type_id)
          .map(([row, counts]) => ({
            id: row.type_id,
            key: row.type_key,
            name: row.type_name,
            ...counts,
          }))
          .sort(
            (a, b) =>
              b.achievementCount - a.achievementCount ||
              a.key.localeCompare(b.key),
          ),
        byRule: families.map((row) => ({
          id: row.id,
          familyId: row.family_id,
          version: row.version,
          title: row.title,
          categoryId: row.category_id,
          categoryName: row.category_name,
          typeId: row.type_id,
          typeKey: row.type_key,
          achievementCount: row.counted,
          needsReviewCount: row.waiting,
        })),
        byAgent: totals
          .filter((row) => !row.total)
          .map((row) => ({
            id: row.key,
            name: row.name,
            sessionCount: row.session_count,
            costUsd: row.cost_usd,
            achievementCount: row.counted,
            costPerAchievementUsd: row.cost_per_achievement_usd,
            unknownPrice: unknownPriceOf(row, unknown),
          })),
        recent: (await withoutWithheldNames(tx, recent)).map(recentAchievement),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// Rule rows summed under their category or type, in the rules' order.
function groupRules(
  rules: readonly AchievementRuleRow[],
  by: (row: AchievementRuleRow) => string,
): [AchievementRuleRow, UsageAchievementCountsRecord][] {
  const groups = new Map<
    string,
    [AchievementRuleRow, UsageAchievementCountsRecord]
  >();
  for (const row of rules) {
    const group = groups.get(by(row));
    if (group) {
      group[1].achievementCount += row.counted;
      group[1].needsReviewCount += row.waiting;
    } else {
      groups.set(by(row), [
        row,
        { achievementCount: row.counted, needsReviewCount: row.waiting },
      ]);
    }
  }
  return [...groups.values()];
}

// The model breakdown alone selects no talk columns.
function conversationOfRow(row: BreakdownRow) {
  return row.talk_cost_usd === undefined
    ? {}
    : { conversation: talkOf(row as TalkColumns) };
}

function counted(condition: SQL | undefined) {
  return sql<number>`count(${turns.id}) FILTER (WHERE ${condition})`.mapWith(
    Number,
  );
}

export function createPostgresUsageReader(db: Database): UsageReader {
  return {
    async executionQueueFlow(windowSec, budget) {
      return executionQueueFlow(
        db,
        windowSec,
        budget,
        await readProviderLineAgentWaits(db),
      );
    },

    seatSessions: (ownerId, viewer) =>
      seatSessions(db, ownerId, viewer, { servedTitle }),

    async installationUsage(budget) {
      const [row] = await db
        .select({
          readAt: sql<Date>`now()`.mapWith((value) => new Date(value)),
          // The scheduler's capacity predicate: a reservation or a worker
          // still being removed holds its slot too.
          executionSlotsUsed: sql<number>`(${db
            .select({ count: sql`count(*)` })
            .from(workerLaunches)
            .where(holdsExecutionSlot())})`.mapWith(Number),
          ...lineCounts(db, budget),
          // Queued turns, not queue rows: a delivered input keeps its row
          // until it settles.
          queuedInputCount: sql<number>`(${db
            .select({ count: sql`count(*)` })
            .from(turns)
            .where(eq(turns.status, "queued"))})`.mapWith(Number),
          ...mentionsWaitingLate(),
          storageUsedBytes:
            sql<number>`coalesce(${storageUsage.bytes}, 0)`.mapWith(Number),
          storageUpdatedAt: storageUsage.updatedAt,
          // An output object stays in the store while any checkpoint naming
          // it is not purged; a later checkpoint names its parent's objects
          // again rather than uploading them. Kept per key by triggers
          // (checkpointOutputObjects).
          outputsUsedBytes:
            sql<number>`coalesce((SELECT ${checkpointOutputTotals.keptBytes} FROM ${checkpointOutputTotals} WHERE ${checkpointOutputTotals.scope} = 'installation'), 0)`.mapWith(
              Number,
            ),
          // A kept key's count moved when its first checkpoint committed; a
          // released key's when the last checkpoint naming it was purged.
          outputsUpdatedAt:
            sql<Date | null>`greatest((SELECT max(${checkpointOutputObjects.firstAt}) FROM ${checkpointOutputObjects}), (SELECT max(${checkpointOutputObjects.releasedAt}) FROM ${checkpointOutputObjects} WHERE ${checkpointOutputObjects.liveRefs} = 0))`.mapWith(
              (value) => new Date(value),
            ),
          // Rows collected before objects_purged_at existed are stamped by
          // the next collection pass that deletes cleanly.
          outputsComplete: sql<boolean>`NOT EXISTS (SELECT 1 FROM ${checkpoints} WHERE ${checkpoints.objectsPurgedAt} IS NULL AND NOT ${checkpoints.outputsRecorded})`,
          // A row per chunk of up to a thousand events: small enough to sum.
          archivedEventsBytes:
            sql<number>`(SELECT coalesce(sum(${sessionEventArchives.bytes}), 0) FROM ${sessionEventArchives})`.mapWith(
              Number,
            ),
          archivedEventsUpdatedAt:
            sql<Date | null>`(SELECT max(${sessionEventArchives.createdAt}) FROM ${sessionEventArchives})`.mapWith(
              (value) => new Date(value),
            ),
          ...installationSessionCounts(db),
        })
        .from(sql`(SELECT 1) AS one`)
        .leftJoin(
          storageUsage,
          eq(storageUsage.scope, INSTALLATION_STORAGE_SCOPE),
        );
      if (!row) throw new Error("installation usage read returned no row");
      const { sessionsLive, sessionsCounted, sessionsSampled, ...rest } = row;
      return {
        ...rest,
        sessions: {
          ...sessionsLive,
          counted: sessionsCounted,
          sampled: sessionsSampled,
        },
      };
    },

    async agentExists(ownerId, agentId) {
      const [row] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, ownerId),
            eq(agents.id, agentId),
            notDeleted(agents),
          ),
        );
      return row !== undefined;
    },

    agentsHiddenFrom: (ownerId, viewer) =>
      agentsHiddenFrom(db, ownerId, viewer),

    agentSpans: (ownerId, userId) => agentSpans(db, ownerId, userId),

    agentCosts: (ownerId, agentIds, since, spans) =>
      agentCostsOf(db, ownerId, agentIds, since, spans),

    async sessionUsage(ownerId, sessionId) {
      const [row] = await db
        .select({
          readAt: sql<Date>`now()`.mapWith((value) => new Date(value)),
          sessionId: sessions.id,
          unmetered: sessions.unmetered,
          costUsd: sql<string>`${sessions.costUsd}::text`,
          providerTokens: sessions.providerTokens,
          reportedTurnCount: counted(
            and(
              inArray(turns.status, TERMINAL_TURN_STATUS_VALUES),
              costReported,
            ),
          ),
          unreportedTurnCount: counted(
            and(
              inArray(turns.status, TERMINAL_TURN_STATUS_VALUES),
              not(costReported),
              not(neverRan),
            ),
          ),
          openTurnCount: counted(inArray(turns.status, IN_FLIGHT_STATUSES)),
          queuedInputCount: counted(eq(turns.status, "queued")),
          estimatedCallCount: sql<number>`(
            SELECT count(*) FROM ${providerUsage}
            WHERE ${providerUsage.sessionId} = ${sessions.id}
              AND ${providerUsage.estimated})`.mapWith(Number),
        })
        .from(sessions)
        .leftJoin(turns, eq(turns.sessionId, sessions.id))
        .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)))
        .groupBy(sessions.id);
      if (!row) return null;
      const [opening] = rowsOf<{
        opened: boolean;
        cost_usd: string;
        incomplete: number;
      }>(
        await db.execute(sql`
          WITH ct AS (${turnsOpening(sql`SELECT ${sessionId}::uuid`)})
          SELECT EXISTS (SELECT 1 FROM ct) AS opened,
                 coalesce(sum(${talkCost}), 0)::text AS cost_usd,
                 (count(*) FILTER (WHERE ${talkIncomplete}))::int AS incomplete
          FROM ${talkFrom}
          JOIN ct ON ct.turn_id = ${conversationCalls.conversationTurnId}
          WHERE ${conversationCalls.state} <> 'released'`),
      );
      return {
        ...row,
        openingTurn: opening?.opened
          ? {
              costUsd: opening.cost_usd,
              incompleteCallCount: opening.incomplete,
            }
          : null,
      };
    },

    async sessionCostSeen(sessionId, viewer) {
      const [row] = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), sessionCostSeenBy(db, viewer)));
      return row !== undefined;
    },

    async usageSummary(filter, period) {
      const bounds = periodBounds(period);
      const parts = usageParts(filter, bounds);
      const split = requesterSplit(sql`cost_usd`, sql`person`);
      const ofPicked = sql`FROM ${turns}
        JOIN picked ON picked.id = ${turns.sessionId} AND ${parts.turn("picked")}`;
      const [row] = rowsOf<
        RequesterTotals & {
          read_at: Date | string;
          until: Date | string;
          session_count: number;
          cost_usd: string;
          provider_tokens: number | string;
          incomplete: number;
          run_seconds: number | string;
        }
      >(
        await db.execute(sql`
          WITH picked AS (
            SELECT ${sessions.id} AS id, ${sessionPart.costUsd} AS cost_usd,
                   ${sessionPart.providerTokens} AS provider_tokens,
                   ${personStarted} AS person, ${sessionPart.made} AS made,
                   ${sessionPart.since} AS part_since, ${sessionPart.until} AS part_until
            FROM ${parts.sessions}
          )
          SELECT now() AS read_at, ${bounds.until} AS until,
                 (count(*) FILTER (WHERE made))::int AS session_count,
                 coalesce(sum(cost_usd), 0)::text AS cost_usd,
                 ${split.personUsd} AS total_person_usd,
                 ${split.agentUsd} AS total_agent_usd,
                 coalesce(sum(provider_tokens), 0) AS provider_tokens,
                 (SELECT count(*) ${ofPicked} WHERE ${incomplete})::int AS incomplete,
                 (SELECT coalesce(floor(sum(${parts.seconds("picked")})), 0)
                  ${ofPicked} WHERE ${ran})::bigint AS run_seconds
          FROM picked`),
      );
      if (!row) throw new Error("usage summary read returned no row");
      return {
        readAt: new Date(row.read_at),
        until: new Date(row.until),
        sessionCount: row.session_count,
        costUsd: row.cost_usd,
        sessionByRequester: requesterOf(row),
        providerTokens: Number(row.provider_tokens),
        incompleteTurnCount: row.incomplete,
        runSeconds: Number(row.run_seconds),
      };
    },

    // The rows are few (provider_usage_session_price_unknown_idx holds
    // them alone), so a period reads them all and keeps its sessions'.
    async unknownPriceUsage(of) {
      const ofSessions = callsOf(of);
      const [row] = await db
        .select({
          callCount: sql<number>`count(*)`.mapWith(Number),
          tokens:
            sql<number>`coalesce(sum(${providerUsage.inputTokens} + ${providerUsage.outputTokens}
            + ${providerUsage.cacheCreationInputTokens} + ${providerUsage.cacheReadInputTokens}), 0)`.mapWith(
              Number,
            ),
        })
        .from(providerUsage)
        .where(and(providerUsage.priceUnknown, ofSessions));
      if (!row) throw new Error("unknown price usage read returned no row");
      return row;
    },

    adminZeroedUsage: (of) => adminZeroedUsageIn(db, callsOf(of)),

    async usageOutcomes(filter, period) {
      const { since, until } = periodBounds(period);
      const parts = usageParts(filter, { since, until });
      const callAgent = agentKey(filter, sql`${conversationCalls.agentId}`);
      // Outcomes are counted per session before the join, so a session's
      // cost adds once however many pull requests it opened. They are of the
      // part it was made in, and its cost of every part.
      const query = sql`
        WITH s AS (
          SELECT ${sessions.id} AS id, ${agentKey(filter, sql`${agentReleases.agentId}`)} AS agent_id,
                 ${sessionPart.costUsd} AS cost_usd, ${sessionPart.providerTokens} AS provider_tokens,
                 ${sessions.preview} AS preview, ${sessionPart.made} AS made,
                 ${sessionPart.used} AS used, ${sessionPart.since} AS part_since,
                 ${sessionPart.until} AS part_until
          FROM ${parts.sessions} ${ofAgent}
        ),
        o AS (
          SELECT ${sessionOutcomes.sessionId} AS session_id, count(*) AS prs,
                 count(*) FILTER (WHERE ${sessionOutcomes.state} = 'merged') AS merged,
                 count(*) FILTER (WHERE ${sessionOutcomes.state} = 'closed') AS closed,
                 count(${sessionOutcomes.filesAdded}) AS files_recorded, sum(${sessionOutcomes.filesAdded}) AS files_added,
                 sum(${sessionOutcomes.filesModified}) AS files_modified, sum(${sessionOutcomes.filesRemoved}) AS files_removed
          FROM ${sessionOutcomes}
          WHERE ${sessionOutcomes.type} = 'github_pull_request'
            AND ${sessionOutcomes.sessionId} IN (SELECT id FROM s)
          GROUP BY ${sessionOutcomes.sessionId}
        ),
        ${incompleteOf(parts)},
        -- The turns that opened these sessions, each once however many it
        -- opened, and their calls: the conversation's share of the outcome.
        ct AS (${turnsOpening(sql`SELECT id FROM s WHERE made`)}),
        c AS (
          SELECT ${callAgent} AS agent_id, grouping(${callAgent}) = 1 AS total,
                 coalesce(sum(${talkCost}), 0) AS cost_usd,
                 count(*) FILTER (WHERE ${talkIncomplete}) AS incomplete,
                 count(*) FILTER (WHERE ${talkUnpriced}) AS unpriced
          FROM ${talkFrom}
          JOIN ct ON ct.turn_id = ${conversationCalls.conversationTurnId}
          WHERE ${conversationCalls.state} <> 'released'
          GROUP BY GROUPING SETS ((${callAgent}), ())
        ),
        g AS (
          SELECT s.agent_id, grouping(s.agent_id) = 1 AS total,
                 count(s.id) FILTER (WHERE s.made AND NOT s.preview)::int AS session_count,
                 coalesce(sum(s.cost_usd), 0) AS cost_usd,
                 coalesce(sum(s.provider_tokens), 0)::bigint AS token_count,
                 coalesce(sum(t.incomplete), 0)::int AS incomplete,
                 (count(*) FILTER (WHERE o.prs > 0 AND NOT s.preview))::int AS sessions_with_pr,
                 (count(*) FILTER (WHERE o.merged > 0 AND NOT s.preview))::int AS sessions_with_merged_pr,
                 coalesce(sum(o.prs), 0)::int AS pr_count,
                 coalesce(sum(o.merged), 0)::int AS merged_pr_count,
                 coalesce(sum(o.closed), 0)::int AS closed_pr_count,
                 jsonb_build_object('added', coalesce(sum(o.files_added), 0)::int, 'modified', coalesce(sum(o.files_modified), 0)::int,
                   'removed', coalesce(sum(o.files_removed), 0)::int, 'recordedPrCount', coalesce(sum(o.files_recorded), 0)::int) AS merged_pr_file_changes,
                 coalesce(sum(s.cost_usd) FILTER (WHERE merged.session_id IS NOT NULL), 0) AS cost_of_merged_sessions_usd
          FROM s
          LEFT JOIN o ON o.session_id = s.id AND s.made
          LEFT JOIN o merged ON merged.session_id = s.id AND merged.merged > 0
          LEFT JOIN t ON t.session_id = s.id AND t.part_since = s.part_since
          GROUP BY GROUPING SETS ((s.agent_id), ())
          HAVING grouping(s.agent_id) = 1 OR bool_or(s.used) OR sum(t.incomplete) > 0
        )
        SELECT now() AS read_at, ${until} AS until, g.agent_id::text AS key,
               ${agents.name} AS name, g.total, g.session_count,
               g.cost_usd::text AS cost_usd, g.token_count, g.incomplete,
               g.sessions_with_pr, g.sessions_with_merged_pr, g.pr_count,
               g.merged_pr_count, g.closed_pr_count, g.merged_pr_file_changes,
               g.cost_of_merged_sessions_usd::text AS cost_of_merged_sessions_usd,
               coalesce(c.cost_usd, 0)::text AS conversation_cost_usd,
               coalesce(c.incomplete, 0)::int AS conversation_incomplete,
               coalesce(c.unpriced, 0)::int AS conversation_unpriced,
               CASE WHEN g.merged_pr_count > 0
                 THEN round((g.cost_usd + coalesce(c.cost_usd, 0)) / g.merged_pr_count, 6)::text
               END AS cost_per_merged_pr_usd,
               EXISTS (SELECT 1 FROM ${sessionOutcomes}
                 WHERE ${sessionOutcomes.type} = 'github_pull_request') AS pull_requests_ever
        FROM g
        LEFT JOIN c ON c.total = g.total
          AND (g.total OR c.agent_id = g.agent_id)
        LEFT JOIN ${agents} ON ${agents.id} = g.agent_id
        ORDER BY g.total DESC, g.cost_usd DESC, key NULLS LAST`;
      const { rows, unknown } = await readSnapshot(db, async (run) => ({
        rows: await run<OutcomeRow>(query),
        unknown: await run<UnknownPriceGroupRow>(
          unknownPriceByKey(filter, parts, "agent"),
        ),
      }));
      const figures = (row: OutcomeRow) => ({
        sessionCount: row.session_count,
        costUsd: row.cost_usd,
        providerTokens: Number(row.token_count),
        incompleteTurnCount: row.incomplete,
        sessionsWithPr: row.sessions_with_pr,
        sessionsWithMergedPr: row.sessions_with_merged_pr,
        prCount: row.pr_count,
        mergedPrCount: row.merged_pr_count,
        closedPrCount: row.closed_pr_count,
        mergedPrFileChanges: row.merged_pr_file_changes,
        costOfMergedSessionsUsd: row.cost_of_merged_sessions_usd,
        costPerMergedPrUsd: row.cost_per_merged_pr_usd,
        conversationCostUsd: row.conversation_cost_usd,
        conversationIncompleteCallCount: row.conversation_incomplete,
        conversationUnknownPriceCallCount: row.conversation_unpriced,
        unknownPrice: unknownPriceOf(row, unknown),
      });
      const total = rows.find((row) => row.total);
      if (!total) throw new Error("usage outcomes read returned no total");
      return {
        readAt: new Date(total.read_at),
        until: new Date(total.until),
        ...figures(total),
        pullRequestsEver: total.pull_requests_ever,
        groups: rows
          .filter((row) => !row.total)
          .map((row) => ({ id: row.key, name: row.name, ...figures(row) })),
      };
    },

    usageAchievements: (filter, options) =>
      usageAchievements(db, filter, options),

    async usageSummaryGroups(filter, period, by) {
      const bounds = periodBounds(period);
      const rows = await executeWithoutJit<SummaryGroupRow>(
        db,
        summaryGroups(filter, usageParts(filter, bounds), bounds.until, by),
      );
      const [first] = rows;
      if (!first) throw new Error("usage summary groups read returned no row");
      return {
        readAt: new Date(first.read_at),
        until: new Date(first.until),
        sessionCount: first.total_session_count,
        costUsd: first.total_cost_usd,
        sessionByRequester: requesterOf(first),
        providerTokens: Number(first.total_provider_tokens),
        incompleteTurnCount: first.total_incomplete,
        runSeconds: Number(first.total_run_seconds),
        groups: rows.flatMap((row) =>
          row.session_count === null
            ? []
            : [
                {
                  id: row.key,
                  name: row.name,
                  sessionCount: row.session_count,
                  costUsd: row.cost_usd ?? "0",
                  incompleteTurnCount: row.incomplete ?? 0,
                  runSeconds: Number(row.run_seconds),
                },
              ],
        ),
      };
    },

    async usageSeries(filter, period, unit, split) {
      const { since, until } = periodBounds(period);
      const counted = usageParts(filter, { since, until });
      const span = seriesBuckets(unit, since, until);
      const day = span.key(sessions.createdAt);
      // The summary's figures per bucket of created_at. Sessions and their
      // turns are each grouped by bucket, never by session, so a long period
      // is two hash aggregates. Run time is summed exactly (numeric) per
      // bucket and floored on the running total, so the buckets add up to
      // the summary's one floor over the whole period.
      const query = sql`
        WITH per_day AS (
          SELECT ${day} AS day,
                 count(*) FILTER (WHERE ${sessionPart.made}) AS session_count,
                 sum(${sessionPart.costUsd}) AS cost_usd,
                 sum(${sessionPart.providerTokens}) AS provider_tokens
          FROM ${counted.sessions}
          GROUP BY 1
        ),
        talk_day AS (
          SELECT ${span.key(conversationCalls.createdAt)} AS day,
                 sum(${talkCost}) AS cost_usd,
                 count(*) FILTER (WHERE ${talkIncomplete}) AS incomplete
          FROM ${talkFrom}
          WHERE ${talkInPeriod(filter, since, until)}
          GROUP BY 1
        ),
        turn_day AS (
          SELECT ${day} AS day,
                 count(*) FILTER (WHERE ${incomplete}) AS incomplete,
                 sum(${counted.seconds("sessions")}) FILTER (WHERE ${ran}) AS seconds
          FROM ${counted.sessions}
          JOIN ${turns} ON ${turns.sessionId} = ${sessions.id} AND ${counted.turn("sessions")}
          GROUP BY 1
        ),
        days AS (${span.slots}),
        buckets AS (
          SELECT days.start AS day, days.date, days.since, days.until, days.days,
                 coalesce(per_day.session_count, 0) AS session_count,
                 coalesce(per_day.cost_usd, 0) AS cost_usd,
                 coalesce(per_day.provider_tokens, 0) AS provider_tokens,
                 coalesce(turn_day.incomplete, 0) AS incomplete,
                 coalesce(turn_day.seconds, 0) AS seconds,
                 coalesce(talk_day.cost_usd, 0) AS talk_cost_usd,
                 coalesce(talk_day.incomplete, 0) AS talk_incomplete
          FROM days
          LEFT JOIN per_day ON per_day.day = days.start
          LEFT JOIN turn_day ON turn_day.day = days.start
          LEFT JOIN talk_day ON talk_day.day = days.start
        )
        SELECT now() AS read_at,
               ${until} AS until,
               date, since, until AS bucket_until, days::int AS days,
               session_count::int AS session_count,
               cost_usd::text AS cost_usd,
               provider_tokens::bigint AS provider_tokens,
               incomplete::int AS incomplete,
               talk_cost_usd::text AS talk_cost_usd,
               talk_incomplete::int AS talk_incomplete,
               (floor(sum(seconds) OVER running)
                 - floor(sum(seconds) OVER running - seconds))::bigint AS run_seconds
        FROM buckets
        WINDOW running AS (ORDER BY day ROWS UNBOUNDED PRECEDING)
        ORDER BY day`;
      type At = Date | string;
      type Row = {
        read_at: At;
        until: At;
        date: string;
        since: At;
        bucket_until: At;
        days: number;
        session_count: number;
        cost_usd: string;
        provider_tokens: number | string;
        incomplete: number;
        run_seconds: number | string;
        talk_cost_usd: string;
        talk_incomplete: number;
      };
      const splitParts = usageParts(
        filter,
        { since, until },
        split?.by === "team",
      );
      const splitKey =
        split === undefined || split.by === "model"
          ? undefined
          : breakdownKeys(filter, split.by);
      const talked = talkInPeriod(filter, since, until);
      const topQuery =
        split &&
        seriesTop({
          split,
          key: splitKey,
          bucketOf: span.key,
          slots: span.slots,
          parts: splitParts,
          talk: { from: talkFrom, cost: talkCost, where: talked },
        });
      // One snapshot, so a split's top and rest add up to the buckets.
      const {
        rows,
        split: parts,
        unknown,
        unknownTalk,
      } = await readSnapshot(db, async (run) => ({
        rows: await run<Row>(query),
        split: topQuery && (await run<SeriesTopRow>(topQuery)),
        unknown: await run<UnknownPriceBucketRow>(
          unknownPriceByBucket(filter, splitParts, split?.by, span),
        ),
        unknownTalk: await run<UnknownPriceBucketRow>(
          unknownPriceTalkByBucket(talked, split?.by, splitKey, span),
        ),
      }));
      const [first] = rows;
      if (!first) throw new Error("usage series read returned no bucket");
      if (parts !== undefined && parts.length !== rows.length)
        throw new Error("usage series split read another bucket count");
      return {
        readAt: new Date(first.read_at),
        until: new Date(first.until),
        ...(parts === undefined
          ? {}
          : {
              top: (parts[0]?.keys ?? []).map((key) => ({
                key: key.key,
                label: key.label,
                kind: key.kind,
                costUsd: key.cost_usd,
              })),
            }),
        buckets: rows.map((row, index) => ({
          ...seriesPart(parts, index, unknown, unknownTalk),
          unknownPrice: unknownPriceOfBucket(unknown, index),
          conversationUnknownPrice: unknownPriceOfBucket(unknownTalk, index),
          date: row.date,
          since: new Date(row.since),
          until: new Date(row.bucket_until),
          days: row.days,
          sessionCount: row.session_count,
          costUsd: row.cost_usd,
          providerTokens: Number(row.provider_tokens),
          incompleteTurnCount: row.incomplete,
          runSeconds: Number(row.run_seconds),
          conversationCostUsd: row.talk_cost_usd,
          conversationIncompleteCallCount: row.talk_incomplete,
        })),
      };
    },

    async usageBreakdown(filter, period, by) {
      const { since, until } = periodBounds(period);
      const parts = usageParts(filter, { since, until }, by === "team");
      const { rows, unknown, split } = await readSnapshot(
        db,
        async (run, tx) => ({
          rows: await run<BreakdownRow>(
            by !== "model"
              ? breakdownByKey(
                  filter,
                  by,
                  parts,
                  talkInPeriod(filter, since, until),
                )
              : breakdownByModel(parts),
          ),
          unknown: await run<UnknownPriceGroupRow>(
            unknownPriceByKey(filter, parts, by),
          ),
          split: await readRequesterTotals(tx, parts.sessions),
        }),
      );
      const total = rows.find((row) => row.total);
      if (!total) throw new Error("usage breakdown read returned no total");
      return {
        rows: rows
          .filter((row) => !row.total)
          .map((row) => ({
            key: row.key,
            label: row.label,
            ...figuresOf(row, unknown),
            ...conversationOfRow(row),
          })),
        totals: {
          ...figuresOf(total, unknown),
          ...conversationOfRow(total),
          sessionByRequester: split,
        },
      };
    },

    // The reconciler's projection: calls since its last pass do not count yet.
    async usagePeople(reach, period) {
      const { since, until } = periodBounds(period);
      // Every place's calls alike, a DM's and a private channel's too: what
      // is read is who asked and what it cost, never what was said.
      const rows = rowsOf<{
        read_at: Date | string;
        until: Date | string;
        total: boolean;
        user_id: string | null;
        label: string | null;
        call_count: number;
        cost_usd: string;
        incomplete: number;
        unpriced: number;
      }>(
        await db.execute(sql`
          SELECT now() AS read_at, ${until} AS until,
                 grouping(${conversationCalls.requesterUserId}) = 1 AS total,
                 ${conversationCalls.requesterUserId}::text AS user_id,
                 ${users.displayName} AS label,
                 count(*)::int AS call_count,
                 coalesce(sum(${talkCost}), 0)::text AS cost_usd,
                 (count(*) FILTER (WHERE ${talkIncomplete}))::int AS incomplete,
                 (count(*) FILTER (WHERE ${talkUnpriced}))::int AS unpriced
          FROM ${talkFrom}
          LEFT JOIN ${users} ON ${users.id} = ${conversationCalls.requesterUserId}
          WHERE ${conversationCalls.createdAt} >= ${since}
            AND ${conversationCalls.createdAt} < ${until}
            AND ${conversationCalls.state} <> 'released'
            AND ${callNarrowed(reach)}
            AND ${rootKindIn(INITIATOR_ROOT_KINDS.person)}
          GROUP BY GROUPING SETS
            ((${conversationCalls.requesterUserId}, ${users.displayName}), ())
          ORDER BY total DESC, sum(${talkCost}) DESC NULLS LAST,
                   label NULLS LAST, user_id NULLS LAST`),
      );
      const [total, ...people] = rows;
      if (!total?.total) throw new Error("usage people read lost its totals");
      const figures = (row: (typeof rows)[number]) => ({
        callCount: row.call_count,
        costUsd: row.cost_usd,
        incompleteCallCount: row.incomplete,
        unknownPriceCallCount: row.unpriced,
      });
      return {
        readAt: new Date(total.read_at),
        until: new Date(total.until),
        people: people.map((row) => ({
          userId: row.user_id,
          label: row.label,
          ...figures(row),
        })),
        totals: figures(total),
      } satisfies UsagePeopleRecord;
    },

    usageSeatTime: (reach, period) => readSeatTime(db, reach, period),

    usageSessions: (filter, options) =>
      readCostliestSessions(db, filter, options),

    async usageTools(filter, tools, limit) {
      const totals = await toolCallTotals(db, filter, {
        since: tools.period.since,
        ...(tools.period.until === undefined
          ? {}
          : { until: tools.period.until }),
        ...(tools.agentId === undefined ? {} : { agentId: tools.agentId }),
        limit,
      });
      const descriptions = await toolDescriptionsOf(
        db,
        filter,
        tools.agentId,
        totals.map((row) => row.name),
      );
      return totals.map((row) => {
        const description = descriptions.get(row.name);
        return description === undefined ? row : { ...row, description };
      });
    },

    usageToolFindings(filter, tools) {
      return toolCallFindings(db, filter, {
        since: tools.period.since,
        ...(tools.period.until === undefined
          ? {}
          : { until: tools.period.until }),
        ...(tools.agentId === undefined ? {} : { agentId: tools.agentId }),
      });
    },

    usageToolCalls(filter, calls) {
      return toolCallPage(
        db,
        filter,
        { ...calls, until: untilOf(calls.period) },
        { servedTitle },
      );
    },

    usageToolDays(filter, tools) {
      return toolCallDays(db, filter, {
        ...(tools.name === undefined ? {} : { name: tools.name }),
        since: tools.period.since,
        ...(tools.period.until === undefined
          ? {}
          : { until: tools.period.until }),
        ...(tools.agentId === undefined ? {} : { agentId: tools.agentId }),
      });
    },

    usageToolHours(filter, { period, ...tools }) {
      return toolCallHours(db, filter, { ...tools, ...period });
    },
  };
}
