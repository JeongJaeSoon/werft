import type {
  ExecutionQueueAgentRecord,
  ExecutionQueueFlowRecord,
  SessionBudget,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { awaitingLaunch, lineEntries } from "./line-facts.ts";
import { turnQueueRead } from "./queue-keys.ts";
import { queueHistory } from "./queue-samples.ts";
import { UNSETTLED_TURN_STATUSES } from "./status-sets.ts";

/**
 * The scheduler's line as `lineCounts` reads it, one row per agent of the
 * waiting sessions, the longest wait first. A session with no release has
 * no agent.
 */
export async function agentLineWaits(
  db: Database,
  budget: SessionBudget,
): Promise<ExecutionQueueAgentRecord[]> {
  const rows = rowsOf<{
    id: string | null;
    slug: string | null;
    name: string | null;
    waiting: number;
    oldest_wait_sec: number;
  }>(
    await db.execute(sql`
    SELECT a.id, a.slug, a.name, count(*)::int AS waiting,
      floor(greatest(extract(epoch FROM now() - min(w.line_since)), 0))::int
        AS oldest_wait_sec
    FROM (${lineEntries(awaitingLaunch(db, budget))}) w
    JOIN ${sessions} s ON s.id = w.session_id
    LEFT JOIN ${agentReleases} r ON r.id = s.agent_release_id
    LEFT JOIN ${agents} a ON a.id = r.agent_id
    GROUP BY a.id, a.slug, a.name
    ORDER BY min(w.line_since), a.slug`),
  );
  return rows.map((row) => ({
    agent:
      row.id === null
        ? null
        : { id: row.id, slug: String(row.slug), name: String(row.name) },
    seatLine: {
      waiting: Number(row.waiting),
      oldestWaitSec: Number(row.oldest_wait_sec),
    },
    modelLine: null,
  }));
}

/** A model call waiting in a provider's line, by the agent it is read back to. */
export type ModelLineWait = {
  agentRow: { id: string; slug: string; name: string } | null;
  waiting: number;
  oldestWaitSeconds: number;
};

/**
 * `seat` with each agent's model calls in a provider's line beside it,
 * summed over connections, models and grades. A call read back to no agent
 * stands with the sessions no agent runs. The longest wait in either line
 * comes first.
 */
export function withModelLine(
  seat: readonly ExecutionQueueAgentRecord[],
  model: readonly ModelLineWait[],
): ExecutionQueueAgentRecord[] {
  const byAgent = new Map<string | null, ExecutionQueueAgentRecord>(
    seat.map((row) => [row.agent?.id ?? null, { ...row }]),
  );
  for (const call of model) {
    const id = call.agentRow?.id ?? null;
    const row = byAgent.get(id) ?? {
      agent: call.agentRow,
      seatLine: null,
      modelLine: null,
    };
    const oldest = Math.floor(call.oldestWaitSeconds);
    row.modelLine = {
      waiting: (row.modelLine?.waiting ?? 0) + call.waiting,
      oldestWaitSec: Math.max(row.modelLine?.oldestWaitSec ?? 0, oldest),
    };
    byAgent.set(id, row);
  }
  const longest = (row: ExecutionQueueAgentRecord) =>
    Math.max(
      row.seatLine?.oldestWaitSec ?? 0,
      row.modelLine?.oldestWaitSec ?? 0,
    );
  return [...byAgent.values()].sort((a, b) => longest(b) - longest(a));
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
 * The scheduler's per-minute samples come with it, read after.
 */
export async function executionQueueFlow(
  db: Database,
  windowSec: number,
  budget: SessionBudget,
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
    agents: await agentLineWaits(db, budget),
  };
}
