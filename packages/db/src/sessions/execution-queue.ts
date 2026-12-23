import type {
  ExecutionQueueAgentRecord,
  ExecutionQueueFlowRecord,
  SeatSessionRecord,
  SessionBudget,
  SessionViewer,
} from "@werft-ai/platform";
import { publicStatus } from "@werft-ai/platform";
import { and, not, type SQL, sql } from "drizzle-orm";
import { sessionVisibleTo } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  sessions,
  turns,
  users,
  workerLaunches,
} from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { awaitingLaunch, lineEntries } from "./line-facts.ts";
import {
  actionableOfSession,
  publicStatusOfSessionIs,
} from "./pending-status.ts";
import { turnQueueRead } from "./queue-keys.ts";
import { queueHistory } from "./queue-samples.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { UNSETTLED_TURN_STATUSES } from "./status-sets.ts";

type AgentRow = { id: string; slug: string; name: string };
/** The agent columns of a row; all null for sessions no agent runs. */
type AgentColumns = { [K in keyof AgentRow]: AgentRow[K] | null };

const agentOf = ({ id, slug, name }: AgentColumns): AgentRow | null =>
  id === null ? null : { id, slug: String(slug), name: String(name) };

/**
 * A read's sessions in each status the operations tab counts, one row per
 * agent. A status is judged as the session list judges it, so the rows add
 * up to `installationSessionCounts`.
 */
async function agentSessionCounts(db: Database) {
  const inStatus = (status: "running" | "needs_input" | "idle") =>
    sql`SELECT ${sessions.agentReleaseId} AS release_id,
        ${status}::text AS status, count(*)::int AS counted
      FROM ${sessions}
      WHERE ${and(
        not(sessionCleanedUp(sessions.id)),
        publicStatusOfSessionIs(db, status),
      )}
      GROUP BY ${sessions.agentReleaseId}`;
  return db.transaction(async (tx) => {
    // As statusCounts: compiling the plan would cost more than running it.
    await tx.execute(sql`SET LOCAL jit = off`);
    return rowsOf<
      AgentColumns & { running: number; needs_input: number; idle: number }
    >(
      await tx.execute(sql`
      SELECT a.id, a.slug, a.name,
        coalesce(sum(c.counted) FILTER (WHERE c.status = 'running'), 0)::int
          AS running,
        coalesce(sum(c.counted) FILTER (WHERE c.status = 'needs_input'), 0)::int
          AS needs_input,
        coalesce(sum(c.counted) FILTER (WHERE c.status = 'idle'), 0)::int
          AS idle
      FROM (${inStatus("running")} UNION ALL ${inStatus("needs_input")}
        UNION ALL ${inStatus("idle")}) c
      LEFT JOIN ${agentReleases} r ON r.id = c.release_id
      LEFT JOIN ${agents} a ON a.id = r.agent_id
      GROUP BY a.id, a.slug, a.name`),
    );
  });
}

/**
 * The scheduler's line as `lineCounts` reads it, one row per agent of the
 * waiting sessions. A session with no release has no agent.
 */
async function agentLineWaits(db: Database, budget: SessionBudget) {
  return rowsOf<AgentColumns & { waiting: number; oldest_wait_sec: number }>(
    await db.execute(sql`
    SELECT a.id, a.slug, a.name, count(*)::int AS waiting,
      floor(greatest(extract(epoch FROM now() - min(w.line_since)), 0))::int
        AS oldest_wait_sec
    FROM (${lineEntries(awaitingLaunch(db, budget))}) w
    JOIN ${sessions} s ON s.id = w.session_id
    LEFT JOIN ${agentReleases} r ON r.id = s.agent_release_id
    LEFT JOIN ${agents} a ON a.id = r.agent_id
    GROUP BY a.id, a.slug, a.name`),
  );
}

/** A model call waiting in a provider's line, by the agent it is read back to. */
export type ModelLineWait = {
  agentRow: AgentRow | null;
  waiting: number;
  oldestWaitSeconds: number;
};

/**
 * Each agent's sessions now, its sessions in the scheduler's line and its
 * model calls in a provider's line, those summed over connections, models
 * and grades. A call read back to no agent stands with the sessions no agent
 * runs. The longest wait in either line comes first, then the most sessions
 * running or waiting for an answer.
 */
async function agentsNow(
  db: Database,
  budget: SessionBudget,
  modelLine: readonly ModelLineWait[],
): Promise<ExecutionQueueAgentRecord[]> {
  const byAgent = new Map<string | null, ExecutionQueueAgentRecord>();
  const rowFor = (agent: AgentRow | null) => {
    const id = agent?.id ?? null;
    const row = byAgent.get(id) ?? {
      agent,
      sessions: { running: 0, needsInput: 0, idle: 0 },
      seatLine: null,
      modelLine: null,
    };
    byAgent.set(id, row);
    return row;
  };
  for (const counts of await agentSessionCounts(db)) {
    rowFor(agentOf(counts)).sessions = {
      running: Number(counts.running),
      needsInput: Number(counts.needs_input),
      idle: Number(counts.idle),
    };
  }
  for (const wait of await agentLineWaits(db, budget)) {
    rowFor(agentOf(wait)).seatLine = {
      waiting: Number(wait.waiting),
      oldestWaitSec: Number(wait.oldest_wait_sec),
    };
  }
  for (const call of modelLine) {
    const row = rowFor(call.agentRow);
    row.modelLine = {
      waiting: (row.modelLine?.waiting ?? 0) + call.waiting,
      oldestWaitSec: Math.max(
        row.modelLine?.oldestWaitSec ?? 0,
        Math.floor(call.oldestWaitSeconds),
      ),
    };
  }
  const longest = (row: ExecutionQueueAgentRecord) =>
    Math.max(
      row.seatLine?.oldestWaitSec ?? -1,
      row.modelLine?.oldestWaitSec ?? -1,
    );
  const busy = ({
    sessions: { running, needsInput },
  }: ExecutionQueueAgentRecord) => running + needsInput;
  return [...byAgent.values()].sort(
    (a, b) => longest(b) - longest(a) || busy(b) - busy(a),
  );
}

/**
 * The execution queue over the `windowSec` before the database's now, read
 * in one statement. A turn ended in the window counts once a worker took it:
 * an input cancelled while queued never ran. The wait runs from when the
 * turn joined the line, as the scheduler orders it, to when a worker took
 * it; each turn is taken once, so its wait is read once.
 *
 * `started_at` has no index of its own. A turn taken in the window either
 * ended since (`ended_at >= started_at`) or has not settled, so the two
 * partial indexes on those answer it. A settled turn whose `ended_at` is
 * NULL is left out: every path that settles a turn writes it.
 *
 * The scheduler's per-minute samples and the agents now come with it, read
 * after.
 */
export async function executionQueueFlow(
  db: Database,
  windowSec: number,
  budget: SessionBudget,
  modelLine: readonly ModelLineWait[] = [],
): Promise<ExecutionQueueFlowRecord> {
  const since = sql`now() - make_interval(secs => ${windowSec})`;
  const waitMs = sql`extract(epoch FROM ${turns.startedAt} - ${turnQueueRead.since}) * 1000`;
  const [row] = rowsOf<{
    read_at: Date | string;
    ended_turns: number;
    claim_wait_p95_ms: number | null;
  }>(
    await db.execute(sql`
    SELECT now() AS read_at,
      (SELECT count(*)::int FROM ${turns}
        WHERE ${turns.endedAt} >= ${since}
          AND ${turns.startedAt} IS NOT NULL) AS ended_turns,
      (SELECT round(percentile_cont(0.95)
          WITHIN GROUP (ORDER BY greatest(${waitMs}, 0)))::float8
        FROM ${turns}
        WHERE ${turns.startedAt} >= ${since}
          AND (${turns.endedAt} >= ${since}
            OR ${turns.status} IN (${sqlLiterals(UNSETTLED_TURN_STATUSES)}))
      ) AS claim_wait_p95_ms
  `),
  );
  if (row === undefined) throw new Error("The queue flow read no row");
  return {
    readAt: new Date(row.read_at),
    endedTurns: Number(row.ended_turns),
    claimWaitP95Ms:
      row.claim_wait_p95_ms === null ? null : Number(row.claim_wait_p95_ms),
    history: await queueHistory(db),
    agents: await agentsNow(db, budget, modelLine),
  };
}

/**
 * The owner's sessions holding an execution slot now that `viewer` may read,
 * the slot held longest first. One the viewer may not read, or the cleanup
 * of unused sessions hid, is left out whole. Whoever sent the first turn
 * started the session, as its summary has it.
 */
export async function seatSessions(
  db: Database,
  ownerId: string,
  viewer: SessionViewer,
  sources: Pick<SessionSourceParticipation, "servedTitle">,
): Promise<SeatSessionRecord[]> {
  const starter: SQL = sql`coalesce((SELECT t.actor_id FROM ${turns} t
    WHERE t.session_id = ${sessions.id} AND t.sequence = 1),
    ${sessions.createdByUserId})`;
  const rows = rowsOf<{
    session_id: string;
    title: string | null;
    agent_id: string | null;
    agent_name: string | null;
    user_id: string | null;
    display_name: string | null;
    status: (typeof sessions.$inferSelect)["status"];
    awaiting_input: boolean;
    held_since: Date | string;
  }>(
    await db.execute(sql`
    SELECT ${sessions.id} AS session_id,
      ${sources.servedTitle("sessions")} AS title,
      a.id AS agent_id, a.name AS agent_name,
      u.id AS user_id, u.display_name,
      ${sessions.status} AS status,
      EXISTS (${actionableOfSession(db)}) AS awaiting_input,
      l.slot_reserved_at AS held_since
    FROM ${workerLaunches} l
    JOIN ${sessions} ON ${sessions.id} = l.session_id
    LEFT JOIN ${agentReleases} r ON r.id = ${sessions.agentReleaseId}
    LEFT JOIN ${agents} a ON a.id = r.agent_id
    LEFT JOIN ${users} u ON u.id = ${starter}
    WHERE l.slot_released_at IS NULL
      AND ${sessions.ownerId} = ${ownerId}
      AND ${sessionVisibleTo(db, viewer)}
      AND NOT ${sessionCleanedUp(sessions.id)}
    ORDER BY l.slot_reserved_at, l.execution_id`),
  );
  return rows.map((row) => ({
    sessionId: row.session_id,
    title: row.title,
    agent:
      row.agent_id === null
        ? null
        : { id: row.agent_id, name: String(row.agent_name) },
    createdBy:
      row.user_id === null
        ? null
        : { userId: row.user_id, displayName: String(row.display_name) },
    status: publicStatus(row.status, row.awaiting_input),
    heldSince: new Date(row.held_since),
  }));
}
