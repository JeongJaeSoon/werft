import {
  ANSWER_RESUME_VALUES,
  type AnswerResume,
  type CheckpointBlockReason,
  CONVERSATION_TURN_PRIORITY_CLASS_VALUES,
  type ConversationTurnPriorityClass,
  checkpointBlockReasonSchema,
  ENDED_ADMISSION_STATES,
  TOOL_AUDIT_BASIS_VALUES,
  TOOL_AUDIT_BASIS_VERDICT,
  type ToolAuditBasis,
} from "@werft-ai/contracts";
import type {
  ConversationRepositoryReadTool,
  RepositoryReadOutcome,
} from "@werft-ai/contracts/repository-reads";
import {
  PROVIDER_LINE_OUTS_KEPT_MS,
  type PricedBy,
  type ProviderCallGrade,
  SEAT_RULES,
  type SessionBudget,
} from "@werft-ai/platform";
import {
  type AnyColumn,
  and,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  ne,
  sql,
} from "drizzle-orm";
import { readRepositoryReadTallies } from "../conversations/index.ts";
import {
  type ProviderThrottleRow,
  providerLineAsking,
  readProviderThrottles,
} from "../limits/index.ts";
import { readPackageAdvisoryListAt } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import { awaitingLaunch } from "../scheduler/index.ts";
import {
  agentReleases,
  agents,
  attempts,
  conversationInputs,
  conversationTurnQueue,
  egressDenials,
  executions,
  judgmentChannelTallies,
  providerCallLine,
  providerLineOuts,
  providerUsageTotals,
  queueMessages,
  sessions,
  storageUsage,
  toolCallAudits,
  turnFailedTotals,
  turnSettledTotals,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import {
  actionableKindsBySession,
  holdsExecutionSlot,
  INSTALLATION_STORAGE_SCOPE,
  leftUnknown,
  readSchedulerPassTotals,
  readWarmSeats,
  readWorkerStartupTotals,
  type SchedulerPassTotals,
  type SETTLED_TURN_STATUSES,
  type WarmSeatState,
  type WorkerStartupTotals,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { readSlackOutboxState } from "../surface/index.ts";

// A tally only grows, and its row stays while its agent's does.
async function readJudgmentTallies(db: Database) {
  const total = (column: AnyColumn) =>
    sql<number>`coalesce(sum(${column}), 0)::float8`.mapWith(Number);
  const [row] = await db
    .select({
      unlistened: total(judgmentChannelTallies.unlistenedCount),
      malformed: total(judgmentChannelTallies.malformedCount),
    })
    .from(judgmentChannelTallies);
  return row ?? { unlistened: 0, malformed: 0 };
}

const withinRecentRefusals = (column: AnyColumn) =>
  sql`${column} > clock_timestamp() - ${RECENT_REFUSALS_SECONDS}::int * interval '1 second'`;

// By session, never labelled by one: which session it was is read off
// egress_denials itself.
async function readRecentEgressDenials(db: Database) {
  const [row] = rowsOf<{ total: number | string; top: number | string }>(
    await db.execute(sql`
    SELECT coalesce(sum(n), 0)::int AS total, coalesce(max(n), 0)::int AS top
    FROM (
      SELECT count(*) AS n FROM ${egressDenials}
      WHERE ${withinRecentRefusals(egressDenials.createdAt)}
      GROUP BY ${egressDenials.sessionId}
    ) s`),
  );
  return { total: Number(row?.total ?? 0), topSession: Number(row?.top ?? 0) };
}

// A basis decides the verdict, so the denying bases pick the refused calls.
// (The report's superRefine in contracts' worker-protocol/tool-call-audit.ts.)
async function readRecentToolDenials(db: Database) {
  const rows = await db
    .select({
      basis: toolCallAudits.basis,
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(toolCallAudits)
    .where(withinRecentRefusals(toolCallAudits.at))
    .groupBy(toolCallAudits.basis);
  return TOOL_DENIAL_BASES.map((basis) => ({
    basis,
    count: rows.find((row) => row.basis === basis)?.count ?? 0,
  }));
}

// Counted by the endings a turn keeps: outcome_unknown is rewritten by an
// operator's recovery decision, and a counter must never lose what it counted.
export type SettledTurnStatus = (typeof SETTLED_TURN_STATUSES)[number];

export type ToolCallOutcome = "ok" | "failed" | "denied" | "unknown";

/** One priority class's conversation turns in the turn queue. */
export type ConversationTurnClassRow = {
  class: ConversationTurnPriorityClass;
  /** Queued, no runtime holding them yet. */
  waiting: number;
  /** How long the oldest of `waiting` has waited since its try was queued; 0 with none. */
  oldestWaitSeconds: number;
  /** Leased: a runtime runs them. */
  running: number;
};

/**
 * The agent label of a line row whose session has no agent, and of one whose
 * agent is not read back. Neither can be an agent's slug (agentSlugSchema).
 */
export const NO_AGENT = "_none";
export const UNKNOWN_AGENT = "_unknown";

/** Model calls standing in a provider's line and still asking, one agent's. */
export type ProviderLineWaitRow = {
  connectionId: string;
  model: string;
  grade: ProviderCallGrade;
  /** The agent's slug, NO_AGENT or UNKNOWN_AGENT. */
  agent: string;
  waiting: number;
  /** Since the earliest first ask of `waiting`. */
  oldestWaitSeconds: number;
};

/** Second-grade calls a standing line let out in the last minute, one agent's. */
export type ProviderLineOutRow = {
  connectionId: string;
  model: string;
  /** The agent's slug, or UNKNOWN_AGENT for an id no agent row has. */
  agent: string;
  sent: number;
};

/**
 * The window the refusal figures are read over. Their rows go at audit
 * retention, so a count of all of them would fall and read as a reset.
 */
export const RECENT_REFUSALS_SECONDS = 600;

/** The tool-call audit bases that refuse a call, in their list's order. */
export const TOOL_DENIAL_BASES = TOOL_AUDIT_BASIS_VALUES.filter(
  (basis) => TOOL_AUDIT_BASIS_VERDICT[basis] === "deny",
);

/**
 * What an open session holds, each session under the first that fits: a
 * worker slot (an open launch), a pause, a checkpoint alone (its workspace
 * volume taken back since it came to rest), or else that volume with no worker.
 */
export const OPEN_SESSION_HOLDINGS = [
  "seat",
  "paused",
  "checkpoint",
  "volume",
] as const;
export type OpenSessionHolding = (typeof OPEN_SESSION_HOLDINGS)[number];

/** One agent's open sessions holding one thing. */
export type OpenSessionRow = {
  /** The agent's slug, NO_AGENT or UNKNOWN_AGENT. */
  agent: string;
  holding: OpenSessionHolding;
  count: number;
};

export type PlatformMetricsSnapshot = {
  /** Sessions not ended, by agent and what they hold; only pairs with one. */
  openSessions: OpenSessionRow[];
  /**
   * Destinations the forward proxy refused that were recorded within the
   * window: all sessions' together, and the most one session recorded.
   */
  recentEgressDenials: { total: number; topSession: number };
  /** Tool calls refused within the window, every denying basis, 0 for none. */
  recentToolDenials: { basis: ToolAuditBasis; count: number }[];
  /** Stored status and admission, with what an actionable request makes of them. */
  sessions: {
    status: string;
    admission: string;
    awaitingApproval: boolean;
    awaitingAnswer: boolean;
    count: number;
  }[];
  settledTurns: {
    status: SettledTurnStatus;
    count: number;
    /** Turns with both timestamps; `le[i]` counts those within `buckets[i]`. */
    timed: number;
    seconds: number;
    le: number[];
  }[];
  /** The `failed` ones of those by their error code, `none` without one. */
  failedTurns: { code: string; count: number }[];
  outcomeUnknownTurns: number;
  /** Open launches whose worker waits for room no node has. */
  waitingForCapacity: number;
  /** Workers started ahead that no session was given, by how far they came. */
  warmSeats: Record<WarmSeatState, number>;
  /** Sessions holding a slot whose last save failed, every reason, 0 for none. */
  unsavedSessions: { reason: CheckpointBlockReason; count: number }[];
  /**
   * Replies held for their work's judgment (`m1_to_task`) M1 spoke to that
   * neither an unasked turn nor a session's turn took, ten minutes on.
   */
  heldRepliesUnanswered: number;
  /** Answers decided on that nothing started, by what became of them. */
  answersResumed: Record<AnswerResume, number>;
  /**
   * Removed Slack installs whose delete is booked and past its 14th business
   * day, not finished and not cancelled.
   */
  slackUninstallPurgesOverdue: number;
  slackOutbox: Awaited<ReturnType<typeof readSlackOutboxState>>;
  /** `firstAt` is the earliest call of the name, whatever its outcome. */
  toolCalls: {
    name: string;
    outcome: ToolCallOutcome;
    count: number;
    firstAt: Date;
  }[];
  providerUsage: {
    model: string;
    pricedBy: PricedBy;
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens: number;
    cacheCreationInputTokens: number;
    /** numeric(…, 6) summed in the database, as text so no cent is lost. */
    costUsd: string;
    firstAt: Date;
  }[];
  /** Null while the scheduler's budget cannot be read. */
  launchQueue: { sessions: number; oldestWaitSeconds: number } | null;
  /** Null while there is no list. */
  packageAdvisoryListAt: Date | null;
  inputQueueOldestAgeSeconds: number;
  /** Every priority class, in its order, zeros for one with no turn. */
  conversationTurns: ConversationTurnClassRow[];
  /**
   * Overheard posts removed from the judgment buffer unread because their
   * agent stopped listening to the channel, every channel's tally summed.
   */
  overheardUnlistenedDropped: number;
  /**
   * Judgment and summary calls whose answer was not in the shape asked for,
   * those asked again included, every channel's tally summed.
   */
  malformedAnswers: number;
  /** Agents' own turns' repository reads, by tool and what each came to. */
  repositoryReads: {
    tool: ConversationRepositoryReadTool;
    outcome: RepositoryReadOutcome;
    count: number;
  }[];
  /**
   * Sessions not stopping, stopped, closing or closed, by the image their
   * newest launch was pinned to; a session never launched is not counted.
   */
  sessionWorkerImages: {
    image: string;
    status: string;
    admission: string;
    count: number;
  }[];
  /**
   * The input bytes the storage counter holds, and the limit they are held
   * to; the limit is null while the installation config cannot be read.
   */
  inputStorage: { usedBytes: number; limitBytes: number | null };
  /** Each connection and model a provider answered 429 with a retry-after. */
  providerThrottles: ProviderThrottleRow[];
  /**
   * Launches a poll told to stop their background work for a waiting
   * person, each once. `handed` of them gave their slot back while the ask
   * stood, in `seconds` from the ask in all, `le[i]` of them within
   * `SEAT_HANDOVER_BUCKETS[i]`. The rest stayed, or are still at it. `late`
   * of those handed gave it back later than `SEAT_RULES.handoverUntoldMs`
   * after they were told: past when the next worker is asked.
   */
  seatHandovers: {
    told: number;
    handed: number;
    seconds: number;
    le: number[];
    late: number;
  };
  /** Only agents with a call in a line; none at all while no line stands. */
  providerLineWaits: ProviderLineWaitRow[];
  /** Only agents a standing line let a call out for in the last minute. */
  providerLineOuts: ProviderLineOutRow[];
  /** Null before any scheduler pass added itself, as under an older scheduler. */
  schedulerPasses: SchedulerPassTotals | null;
  /** Only start kinds a worker reported; none under an older gateway. */
  workerStartups: WorkerStartupTotals[];
};

/**
 * Upper bounds of the seat-handover histogram, in seconds: a worker stops
 * its background work, waits its engine out, captures and goes within about
 * two minutes at the longest.
 */
export const SEAT_HANDOVER_BUCKETS = [5, 15, 30, 60, 120, 300] as const;

export type PlatformMetricsOptions = {
  /**
   * The scheduler's, so the launch queue is the one it drains. Null while it
   * cannot be read: the queue is left out, not counted under a guess.
   */
  budget: SessionBudget | null;
  /** Ascending upper bounds of the turn-duration histogram, in seconds. */
  buckets: readonly number[];
  /** STORAGE_LIMIT_BYTES as the API applies it; null while it cannot be read. */
  storageLimitBytes: number | null;
};

/**
 * Installation-wide figures for the platform metrics, read from the tables
 * the API reads. Totals come from rows that are never deleted, so a reader
 * restart or a second reader reports the same numbers.
 */
export async function readPlatformMetrics(
  db: Database,
  options: PlatformMetricsOptions,
): Promise<PlatformMetricsSnapshot> {
  const [
    openSessions,
    sessionRows,
    settledTurns,
    failedTurns,
    outcomeUnknownTurns,
    waitingForCapacity,
    warmSeats,
    unsavedSessions,
    heldRepliesUnanswered,
    answersResumed,
    slackUninstallPurgesOverdue,
    slackOutbox,
    toolCallRows,
    providerUsageRows,
    launchQueue,
    inputQueueOldestAgeSeconds,
    conversationTurns,
    judgmentTallies,
    repositoryReads,
    sessionWorkerImages,
    storageUsedBytes,
    providerThrottles,
    seatHandovers,
    providerLineWaits,
    providerLineOuts,
    schedulerPasses,
    workerStartups,
    recentEgressDenials,
    recentToolDenials,
    packageAdvisoryListAt,
  ] = await Promise.all([
    readOpenSessions(db),
    readSessions(db),
    readSettledTurns(db, options.buckets),
    readFailedTurns(db),
    readOutcomeUnknownTurns(db),
    readWaitingForCapacity(db),
    readWarmSeats(db),
    readUnsavedSessions(db),
    readHeldRepliesUnanswered(db),
    readAnswersResumed(db),
    readSlackUninstallPurgesOverdue(db),
    readSlackOutboxState(db),
    readToolCalls(db),
    readProviderUsage(db),
    options.budget === null ? null : readLaunchQueue(db, options.budget),
    readInputQueueOldestAge(db),
    readConversationTurns(db),
    readJudgmentTallies(db),
    readRepositoryReadTallies(db),
    readSessionWorkerImages(db),
    readStorageUsed(db),
    readProviderThrottles(db),
    readSeatHandovers(db),
    readProviderLineWaits(db),
    readProviderLineOuts(db),
    readSchedulerPassTotals(db),
    readWorkerStartupTotals(db),
    readRecentEgressDenials(db),
    readRecentToolDenials(db),
    readPackageAdvisoryListAt(db),
  ]);
  return {
    openSessions,
    recentEgressDenials,
    recentToolDenials,
    sessions: sessionRows,
    settledTurns,
    failedTurns,
    outcomeUnknownTurns,
    waitingForCapacity,
    warmSeats,
    unsavedSessions,
    heldRepliesUnanswered,
    answersResumed,
    slackUninstallPurgesOverdue,
    slackOutbox,
    toolCalls: toolCallRows,
    providerUsage: providerUsageRows,
    launchQueue,
    packageAdvisoryListAt,
    inputQueueOldestAgeSeconds,
    conversationTurns,
    overheardUnlistenedDropped: judgmentTallies.unlistened,
    malformedAnswers: judgmentTallies.malformed,
    repositoryReads,
    sessionWorkerImages,
    inputStorage: {
      usedBytes: storageUsedBytes,
      limitBytes: options.storageLimitBytes,
    },
    providerThrottles,
    seatHandovers,
    providerLineWaits,
    providerLineOuts,
    schedulerPasses,
    workerStartups,
  };
}

// Only the launches a handover was told to, which their own index holds. A
// launch's row goes when its session is purged, as its turns do.
async function readSeatHandovers(db: Database) {
  const handed = sql`${workerLaunches.slotReleasedAt} IS NOT NULL
    AND ${workerLaunches.handoverRequestedAt} IS NOT NULL
    AND ${workerLaunches.handoverToldAt} >= ${workerLaunches.handoverRequestedAt}`;
  const seconds = sql`greatest(extract(epoch FROM ${workerLaunches.slotReleasedAt} - ${workerLaunches.handoverRequestedAt}), 0)`;
  const le = SEAT_HANDOVER_BUCKETS.map(
    (bound) =>
      sql`count(*) FILTER (WHERE ${handed} AND ${seconds} <= ${bound})::int`,
  );
  const counted = sql.raw(`${SEAT_RULES.handoverUntoldMs} * interval '1 ms'`);
  const late = sql`${handed} AND ${workerLaunches.slotReleasedAt} - ${workerLaunches.handoverToldAt} > ${counted}`;
  const [row] = rowsOf<{
    told: number;
    handed: number;
    seconds: number;
    le: (number | null)[];
    late: number;
  }>(
    await db.execute(sql`
    SELECT count(*)::int AS told,
      count(*) FILTER (WHERE ${handed})::int AS handed,
      coalesce(sum(${seconds}) FILTER (WHERE ${handed}), 0)::float8 AS seconds,
      ARRAY[${sql.join(le, sql`, `)}] AS le,
      count(*) FILTER (WHERE ${late})::int AS late
    FROM ${workerLaunches}
    WHERE ${workerLaunches.handoverToldAt} IS NOT NULL
  `),
  );
  return {
    told: Number(row?.told ?? 0),
    handed: Number(row?.handed ?? 0),
    seconds: Number(row?.seconds ?? 0),
    le: SEAT_HANDOVER_BUCKETS.map((_, i) => Number(row?.le[i] ?? 0)),
    late: Number(row?.late ?? 0),
  };
}

/**
 * Only an agent's own work is labelled: an owner key of a person, a key or a
 * session is left out, so no person's id reaches a label.
 */
async function readProviderLineOuts(
  db: Database,
): Promise<ProviderLineOutRow[]> {
  const rows = rowsOf<{
    connection_id: string;
    model: string;
    agent: string;
    sent: number | string;
  }>(
    await db.execute(sql`
    SELECT o.connection_id, o.model,
      coalesce(CASE
        WHEN o.owner_key ~ '^agent:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (SELECT a.slug FROM ${agents} a
            WHERE a.id = substr(o.owner_key, 7)::uuid)
      END, ${UNKNOWN_AGENT}) AS agent,
      count(*)::int AS sent
    FROM ${providerLineOuts} o
    WHERE o.owner_key LIKE 'agent:%'
      AND o.out_at > clock_timestamp() - ${PROVIDER_LINE_OUTS_KEPT_MS}::int * interval '1 millisecond'
    GROUP BY 1, 2, 3`),
  );
  return rows.map((row) => ({
    connectionId: row.connection_id,
    model: row.model,
    agent: row.agent,
    sent: Number(row.sent),
  }));
}

/**
 * A line row's key names only its caller's turn, attempt or input
 * (askProviderLineFor); the agent is read back through it. A conversation
 * call's key is not: conversation_calls has no index on the key alone, and
 * every scrape would read that whole table.
 */
async function readProviderLineWaits(
  db: Database,
): Promise<ProviderLineWaitRow[]> {
  return (await readProviderLineAgentWaits(db)).map(
    ({ agentRow: _, ...row }) => row,
  );
}

/** A `ProviderLineWaitRow` with the agent's row, null with none read back. */
export type ProviderLineAgentWaitRow = ProviderLineWaitRow & {
  agentRow: { id: string; slug: string; name: string } | null;
};

/** As the metrics read the line, for a screen that names each agent. */
export async function readProviderLineAgentWaits(
  db: Database,
): Promise<ProviderLineAgentWaitRow[]> {
  // An agent's id as text, or NO_AGENT for a session no agent runs.
  const ofSession = sql`coalesce(r.agent_id::text, ${NO_AGENT})
    FROM ${sessions} s
    LEFT JOIN ${agentReleases} r ON r.id = s.agent_release_id`;
  const rows = rowsOf<{
    connection_id: string;
    model: string;
    grade: ProviderCallGrade;
    agent: string;
    agent_id: string | null;
    agent_name: string | null;
    waiting: number | string;
    oldest: number | string;
  }>(
    await db.execute(sql`
    SELECT w.connection_id, w.model, w.grade,
      coalesce(a.slug, CASE WHEN w.agent_ref = ${NO_AGENT}
        THEN ${NO_AGENT} ELSE ${UNKNOWN_AGENT} END) AS agent,
      a.id AS agent_id, a.name AS agent_name, count(*)::int AS waiting,
      extract(epoch FROM clock_timestamp() - min(w.waiting_since))::float8 AS oldest
    FROM (
      SELECT l.connection_id, l.model, l.grade, l.waiting_since,
        CASE
          WHEN l.line_key ~ '^turn:[0-9]{1,18}$' THEN (SELECT ${ofSession}
            JOIN ${turns} t ON t.session_id = s.id
            WHERE t.id = substr(l.line_key, 6)::bigint)
          WHEN l.line_key LIKE 'attempt:%' THEN (SELECT ${ofSession}
            JOIN ${attempts} t ON t.session_id = s.id
            WHERE t.id = substr(l.line_key, 9))
          WHEN l.line_key ~ '^input:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (SELECT i.agent_id::text FROM ${conversationInputs} i
              WHERE i.id = substr(l.line_key, 7)::uuid)
        END AS agent_ref
      FROM ${providerCallLine} l
      WHERE ${providerLineAsking(sql`l`)}
    ) w
    LEFT JOIN ${agents} a ON a.id = CASE WHEN left(w.agent_ref, 1) = '_'
      THEN NULL ELSE w.agent_ref::uuid END
    GROUP BY 1, 2, 3, 4, 5, 6`),
  );
  return rows.map((row) => ({
    connectionId: row.connection_id,
    model: row.model,
    grade: row.grade,
    agent: row.agent,
    agentRow:
      row.agent_id === null
        ? null
        : {
            id: row.agent_id,
            slug: row.agent,
            name: String(row.agent_name),
          },
    waiting: Number(row.waiting),
    oldestWaitSeconds: Math.max(Number(row.oldest), 0),
  }));
}

async function readStorageUsed(db: Database) {
  const [row] = await db
    .select({ bytes: storageUsage.bytes })
    .from(storageUsage)
    .where(eq(storageUsage.scope, INSTALLATION_STORAGE_SCOPE));
  return row?.bytes ?? 0;
}

async function readSessionWorkerImages(db: Database) {
  const rows = rowsOf<{
    image: string;
    status: string;
    admission: string;
    count: number | string;
  }>(
    await db.execute(sql`
    SELECT image, status, admission, count(*)::int AS count
    FROM (
      SELECT DISTINCT ON (l.session_id)
        l.image, s.status, s.admission_state AS admission
      FROM ${workerLaunches} l
      JOIN ${sessions} s ON s.id = l.session_id
      WHERE l.image IS NOT NULL
        AND s.admission_state NOT IN (${sql.join(
          ENDED_ADMISSION_STATES.map((admission) => sql`${admission}`),
          sql`, `,
        )})
      ORDER BY l.session_id, l.created_at DESC, l.generation DESC
    ) newest
    GROUP BY 1, 2, 3
  `),
  );
  return rows.map((row) => ({
    image: row.image,
    status: row.status,
    admission: row.admission,
    count: Number(row.count),
  }));
}

// Every open session is read once per scrape; counting by release first
// joins agents per release, not per session. The open launches are few, so
// they are hashed once rather than probed per session.
async function readOpenSessions(db: Database): Promise<OpenSessionRow[]> {
  const rows = rowsOf<{
    agent: string;
    holding: OpenSessionHolding;
    count: number | string;
  }>(
    await db.execute(sql`
    SELECT coalesce(a.slug, CASE WHEN o.release_id IS NULL
        THEN ${NO_AGENT} ELSE ${UNKNOWN_AGENT} END) AS agent,
      o.holding, sum(o.n)::bigint AS count
    FROM (
      SELECT s.agent_release_id AS release_id,
        CASE
          WHEN l.session_id IS NOT NULL THEN 'seat'
          WHEN s.admission_state IN ('pausing', 'paused') THEN 'paused'
          WHEN s.admission_state = 'active' AND s.workspace_reclaimed_at
            >= coalesce(s.rested_at, s.workspace_reclaimed_at) THEN 'checkpoint'
          ELSE 'volume'
        END AS holding,
        count(*) AS n
      FROM ${sessions} s
      LEFT JOIN (
        SELECT DISTINCT session_id FROM ${workerLaunches}
        WHERE slot_released_at IS NULL AND session_id IS NOT NULL
      ) l ON l.session_id = s.id
      WHERE s.admission_state NOT IN (${sql.join(
        ENDED_ADMISSION_STATES.map((admission) => sql`${admission}`),
        sql`, `,
      )})
      GROUP BY 1, 2
    ) o
    LEFT JOIN ${agentReleases} r ON r.id = o.release_id
    LEFT JOIN ${agents} a ON a.id = r.agent_id
    GROUP BY 1, 2`),
  );
  return rows.map((row) => ({
    agent: row.agent,
    holding: row.holding,
    count: Number(row.count),
  }));
}

// The few sessions with an actionable request are hashed once; a probe of
// each session's requests ran twice per session.
async function readSessions(db: Database) {
  const kinds = actionableKindsBySession(db);
  return db
    .select({
      status: sessions.status,
      admission: sessions.admissionState,
      awaitingApproval: sql<boolean>`coalesce(${kinds.permission}, false)`.as(
        "awaiting_approval",
      ),
      awaitingAnswer: sql<boolean>`coalesce(${kinds.question}, false)`.as(
        "awaiting_answer",
      ),
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(sessions)
    .leftJoin(kinds, eq(kinds.sessionId, sessions.id))
    .groupBy(sql`1, 2, 3, 4`);
}

/**
 * The longest histogram bound the settled-turn totals answer exactly: they
 * keep a turn's duration rounded up to whole seconds, up to this, and a
 * bound reads `upto <= bound`.
 */
export const SETTLED_TURN_BOUND_MAX_SECONDS = 3600;

function readFailedTurns(db: Database) {
  return db
    .select({ code: turnFailedTotals.errorCode, count: turnFailedTotals.turns })
    .from(turnFailedTotals)
    .where(gt(turnFailedTotals.turns, 0))
    .orderBy(turnFailedTotals.errorCode);
}

// The totals the turns' triggers keep, never the turns: a scrape reads a
// few thousand rows however many turns there are.
async function readSettledTurns(db: Database, buckets: readonly number[]) {
  const unexact = buckets.find(
    (bound) =>
      !Number.isInteger(bound) || bound > SETTLED_TURN_BOUND_MAX_SECONDS,
  );
  if (unexact !== undefined) {
    throw new Error(
      `turn duration bound ${unexact} is not whole seconds up to ${SETTLED_TURN_BOUND_MAX_SECONDS}`,
    );
  }
  const t = turnSettledTotals;
  const le = buckets.map(
    (bound) =>
      sql`coalesce(sum(${t.turns}) FILTER (WHERE ${t.upto} >= 0 AND ${t.upto} <= ${bound}), 0)::int`,
  );
  const rows = rowsOf<{
    status: SettledTurnStatus;
    count: number;
    timed: number;
    seconds: number;
    le: (number | null)[];
  }>(
    await db.execute(sql`
    SELECT ${t.status} AS status,
      sum(${t.turns})::int AS count,
      coalesce(sum(${t.turns}) FILTER (WHERE ${t.upto} >= 0), 0)::int AS timed,
      sum(${t.seconds})::float8 AS seconds,
      ARRAY[${le.length === 0 ? sql`NULL::int` : sql.join(le, sql`, `)}] AS le
    FROM ${t}
    GROUP BY 1
    HAVING sum(${t.turns}) > 0
  `),
  );
  return rows.map((row) => ({
    status: row.status,
    count: Number(row.count),
    timed: Number(row.timed),
    seconds: Number(row.seconds),
    le: buckets.map((_, i) => Number(row.le[i] ?? 0)),
  }));
}

async function readOutcomeUnknownTurns(db: Database) {
  const [row] = await db
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(turns.status, "outcome_unknown"),
        // One on a closed session waits for no one's decision, nor does one
        // the session went on without.
        ne(sessions.admissionState, "closed"),
        sql`NOT ${leftUnknown('"turns"')}`,
      ),
    );
  return row?.count ?? 0;
}

async function readWaitingForCapacity(db: Database) {
  const [row] = await db
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(workerLaunches)
    .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
    .where(
      and(
        // No session waits for a warm worker's room.
        holdsExecutionSlot(),
        isNotNull(workerLaunches.capacityWaitSince),
        // A worker that claimed it is no longer waiting, cleared or not.
        isNull(workerLaunches.claimedAttemptId),
        eq(executions.desiredState, "running"),
      ),
    );
  return row?.count ?? 0;
}

async function readUnsavedSessions(db: Database) {
  const rows = await db
    .select({
      reason: sessions.checkpointPendingReason,
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(workerLaunches)
    .innerJoin(sessions, eq(sessions.executionId, workerLaunches.executionId))
    .where(
      and(
        isNull(workerLaunches.slotReleasedAt),
        isNotNull(sessions.checkpointPendingReason),
      ),
    )
    .groupBy(sessions.checkpointPendingReason);
  return checkpointBlockReasonSchema.options.map((reason) => ({
    reason,
    count: rows.find((row) => row.reason === reason)?.count ?? 0,
  }));
}

// By post: a post held twice is one reply, answered by an unasked turn of
// any of its judgments (an `m1` one too) or by a session turn of its input.
async function readHeldRepliesUnanswered(db: Database) {
  const [row] = rowsOf<{ count: string }>(
    await db.execute(sql`
      SELECT count(*) AS count FROM (
        SELECT j.agent_id, j.slack_team_id, j.slack_channel_id, j.target_ts
        FROM conversation_judgments j
        WHERE j.target_ts IS NOT NULL
        GROUP BY j.agent_id, j.slack_team_id, j.slack_channel_id, j.target_ts
        HAVING bool_or(j.grade = 'm1_to_task' AND j.decision = 'speak'
            AND j.judged_at < now() - interval '10 minutes')
          AND bool_and(j.turn_id IS NULL)) p
      WHERE NOT EXISTS (
        SELECT 1 FROM conversation_inputs i
        WHERE i.agent_id = p.agent_id
          AND i.slack_team_id = p.slack_team_id
          AND i.slack_channel_id = p.slack_channel_id
          AND i.slack_ts = p.target_ts AND i.turn_id IS NOT NULL)`),
  );
  return Number(row?.count ?? 0);
}

async function readAnswersResumed(db: Database) {
  const rows = rowsOf<{ result: AnswerResume; count: number }>(
    await db.execute(sql`
      SELECT answer_resume AS result, count(*)::int AS count
      FROM conversation_judgments WHERE answer_resume IS NOT NULL
      GROUP BY answer_resume`),
  );
  const counts = new Map(rows.map((row) => [row.result, row.count]));
  return Object.fromEntries(
    ANSWER_RESUME_VALUES.map((result) => [result, counts.get(result) ?? 0]),
  ) as Record<AnswerResume, number>;
}

async function readSlackUninstallPurgesOverdue(db: Database) {
  const [row] = rowsOf<{ count: string }>(
    await db.execute(sql`
      SELECT count(*) AS count FROM slack_uninstall_purges
      WHERE cancelled_at IS NULL AND finished_at IS NULL AND due_at < now()`),
  );
  return Number(row?.count ?? 0);
}

// A call whose permission request a person denied counts as denied. tool_use
// ids come from the provider and are unique, so the pair names one call even
// when the answer reached a later attempt than the one that asked (a parked
// request). tool_call_outcomes counts every call under its stored outcome; the
// few denied ones are moved here. `first_at` is the name's first call,
// across its outcomes.
async function readToolCalls(db: Database) {
  const rows = rowsOf<{
    name: string;
    outcome: ToolCallOutcome;
    count: number | string;
    first_at: Date | string;
  }>(
    await db.execute(sql`
    WITH denied AS (
      SELECT DISTINCT session_id, tool_use_id FROM pending_requests
      WHERE kind = 'permission' AND (answer ->> 'decision') = 'deny'
        AND tool_use_id IS NOT NULL
    ),
    moved AS (
      SELECT c.name, c.outcome, count(*) AS calls
      FROM denied d
      JOIN tool_calls c ON c.session_id = d.session_id AND c.tool_use_id = d.tool_use_id
      GROUP BY c.name, c.outcome
    ),
    counted AS (
      SELECT t.name, t.outcome, t.calls - coalesce(m.calls, 0) AS calls
      FROM tool_call_outcomes t
      LEFT JOIN moved m ON m.name = t.name AND m.outcome = t.outcome
      UNION ALL
      SELECT name, 'denied', sum(calls) FROM moved GROUP BY name
    )
    SELECT counted.name, counted.outcome, counted.calls::bigint AS count, f.first_at
    FROM counted
    JOIN (SELECT name, min(first_at) AS first_at FROM tool_call_outcomes GROUP BY name) f
      ON f.name = counted.name
    WHERE counted.calls > 0`),
  );
  return rows.map((row) => ({
    name: row.name,
    outcome: row.outcome,
    count: Number(row.count),
    firstAt: new Date(row.first_at),
  }));
}

async function readProviderUsage(db: Database) {
  const total = (column: AnyColumn) => sql<number>`${column}`.mapWith(Number);
  const rows = await db
    .select({
      model: providerUsageTotals.model,
      pricedBy: sql<PricedBy>`${providerUsageTotals.pricedBy}`,
      inputTokens: total(providerUsageTotals.inputTokens),
      outputTokens: total(providerUsageTotals.outputTokens),
      cacheReadInputTokens: total(providerUsageTotals.cacheReadInputTokens),
      cacheCreationInputTokens: total(
        providerUsageTotals.cacheCreationInputTokens,
      ),
      costUsd: sql<string>`${providerUsageTotals.costUsd}::text`,
      firstAt: providerUsageTotals.firstAt,
    })
    .from(providerUsageTotals)
    .where(gt(providerUsageTotals.calls, 0));
  const firstOf = new Map<string, number>();
  for (const row of rows) {
    const at = row.firstAt.getTime();
    firstOf.set(row.model, Math.min(firstOf.get(row.model) ?? at, at));
  }
  return rows.map((row) => ({
    ...row,
    firstAt: new Date(firstOf.get(row.model) ?? row.firstAt.getTime()),
  }));
}

async function readLaunchQueue(db: Database, budget: SessionBudget) {
  const [row] = await db
    .select({
      sessions: sql<number>`count(*)`.mapWith(Number),
      oldestWaitSeconds:
        sql<number>`coalesce(extract(epoch FROM clock_timestamp() - min(${unassignedSessions.signaledAt})), 0)::float8`.mapWith(
          Number,
        ),
    })
    .from(unassignedSessions)
    .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
    .where(awaitingLaunch(db, budget));
  return {
    sessions: row?.sessions ?? 0,
    oldestWaitSeconds: Math.max(row?.oldestWaitSeconds ?? 0, 0),
  };
}

// infra/datadog/conf.d/postgres.d/conf.yaml's queue.oldest_age_seconds, so a
// Kubernetes install reads the same figure from the metrics endpoint.
async function readInputQueueOldestAge(db: Database) {
  const [row] = await db
    .select({
      seconds:
        sql<number>`coalesce(extract(epoch FROM clock_timestamp() - min(${queueMessages.createdAt})), 0)::float8`.mapWith(
          Number,
        ),
    })
    .from(queueMessages)
    .where(
      and(
        isNull(queueMessages.claimedBy),
        lte(queueMessages.visibleAt, sql`clock_timestamp()`),
      ),
    );
  return Math.max(row?.seconds ?? 0, 0);
}

// A row with no class, queued by an image older than the column, is read as
// `called`, as the queue's lease order reads it.
async function readConversationTurns(
  db: Database,
): Promise<ConversationTurnClassRow[]> {
  const q = conversationTurnQueue;
  const queued = sql`${q.state} = 'queued'`;
  const rows = rowsOf<{
    class: ConversationTurnPriorityClass;
    waiting: number | string;
    oldest: number | string;
    running: number | string;
  }>(
    await db.execute(sql`
    SELECT coalesce(${q.priorityClass}, 'called') AS class,
      count(*) FILTER (WHERE ${queued})::int AS waiting,
      coalesce(extract(epoch FROM clock_timestamp()
        - min(${q.createdAt}) FILTER (WHERE ${queued})), 0)::float8 AS oldest,
      count(*) FILTER (WHERE ${q.state} = 'leased')::int AS running
    FROM ${q}
    WHERE ${q.state} IN ('queued', 'leased')
    GROUP BY 1`),
  );
  return CONVERSATION_TURN_PRIORITY_CLASS_VALUES.map((value) => {
    const row = rows.find((r) => r.class === value);
    return {
      class: value,
      waiting: Number(row?.waiting ?? 0),
      oldestWaitSeconds: Math.max(Number(row?.oldest ?? 0), 0),
      running: Number(row?.running ?? 0),
    };
  });
}
