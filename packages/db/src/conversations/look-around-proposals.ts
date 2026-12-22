import type {
  LookAroundItem,
  LookAroundSource,
  LookAroundTargetKey,
  TaskProposalState,
} from "@werft-ai/contracts";
import {
  type LookAroundProposalStore,
  lookAroundProposalSkip,
  lookAroundTargetKey,
  type WerftMcpCall,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import {
  causeIsLookAround,
  causeOfTurn,
  routineOfTurn,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, routines, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// The places an item of each kind is found in.
const ITEM_SOURCES: Record<
  LookAroundItem["kind"],
  readonly LookAroundSource["kind"][]
> = {
  issue: ["issues", "code"],
  pull_request: ["issues", "code"],
  workflow: ["ci"],
  task: ["past_tasks"],
  connector_item: ["connector"],
};

/**
 * The look-around run the call's attempt is running a turn of, read from its
 * grant alone: the session's agent and its workspace, the routine the running
 * turn's cause names (one of that agent's look-around routines, in that
 * workspace), and its run. Null for any other turn, and between turns.
 */
async function lookAroundRunOf(db: Database, call: WerftMcpCall) {
  const [session] = await db
    .select({ workspaceId: agents.workspaceId, agentId: agents.id })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, call.sessionId))
    .limit(1);
  if (session === undefined) return null;
  const [running] = await db
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, call.sessionId),
        eq(turns.attemptId, call.attemptId),
        eq(turns.status, "running"),
      ),
    )
    .limit(1);
  if (running === undefined) return null;
  const cause = await causeOfTurn(db, {
    sessionId: call.sessionId,
    turn: { sequence: running.sequence },
  });
  if (!(await causeIsLookAround(db, cause, session.agentId))) return null;
  const run = await routineOfTurn(db, {
    sessionId: call.sessionId,
    agentId: session.agentId,
    cause,
  });
  if (run.routine_run_id === undefined) return null;
  const [routine] = await db
    .select({ sources: routines.sources })
    .from(routines)
    .where(
      and(
        eq(routines.id, run.routine_id),
        eq(routines.workspaceId, session.workspaceId),
        eq(routines.agentId, session.agentId),
        eq(routines.kind, "look_around"),
      ),
    )
    .limit(1);
  if (routine === undefined) return null;
  return {
    workspaceId: session.workspaceId,
    agentId: session.agentId,
    runId: run.routine_run_id,
    sources: routine.sources ?? [],
  };
}

/**
 * A look-around run's proposals, one row each in `task_proposals` and
 * nothing else: no post, no other table. `openForMs`: how long a proposal
 * opened now stays open, as the installation says.
 */
export function createPostgresLookAroundProposals(
  db: Database,
  options: { openForMs: () => Promise<number> },
): LookAroundProposalStore {
  return {
    inLookAroundRun: async (call) => (await lookAroundRunOf(db, call)) !== null,

    propose: async (call, input) => {
      const openForMs = await options.openForMs();
      return db.transaction(async (tx) => {
        const run = await lookAroundRunOf(tx, call);
        if (run === null) {
          return { outcome: "refused", reason: "not_look_around" };
        }
        const source = run.sources.find((s) => s.id === input.sourceId);
        if (source === undefined) {
          return { outcome: "refused", reason: "unknown_source" };
        }
        if (!ITEM_SOURCES[input.item.kind].includes(source.kind)) {
          return { outcome: "refused", reason: "item_not_of_source" };
        }
        const target = lookAroundTargetKey(source.id, input.item);
        // Two calls about one target judge it in turn.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`task_proposals:${run.agentId}:${target}`}, 0))`,
        );
        const rows = rowsOf<{
          target_key: LookAroundTargetKey;
          state: TaskProposalState;
          expires_at: Date | string;
          now: Date | string;
        }>(
          await tx.execute(sql`
            SELECT p.target_key, p.state, p.expires_at, n.now
            FROM (SELECT now() AS now) n
            LEFT JOIN task_proposals p
              ON p.workspace_id = ${run.workspaceId}::uuid
              AND p.agent_id = ${run.agentId}::uuid
              AND p.target_key = ${target}`),
        );
        const now = new Date(rows[0]?.now ?? Date.now()).getTime();
        const reason = lookAroundProposalSkip({
          target,
          // The model's reading: one later than now is taken as now.
          changedAt: Math.min(input.changedAt, now),
          now,
          proposals: rows.flatMap((row) =>
            row.target_key === null
              ? []
              : [
                  {
                    target: row.target_key,
                    state: row.state,
                    expiresAt: new Date(row.expires_at).getTime(),
                  },
                ],
          ),
          openWork: [],
        });
        if (reason !== null) return { outcome: "skipped", reason };
        const [opened] = rowsOf<{ expires_at: Date | string }>(
          await tx.execute(sql`
            INSERT INTO task_proposals (
              id, workspace_id, agent_id, source_kind, routine_run_id,
              target_key, importance, draft, state, opened_at, expires_at
            ) VALUES (
              ${input.proposalId}::uuid, ${run.workspaceId}::uuid,
              ${run.agentId}::uuid, 'look_around', ${run.runId}::uuid,
              ${target}, ${input.importance},
              ${JSON.stringify(input.draft)}::jsonb, 'open',
              now(), now() + ${openForMs} * interval '1 millisecond'
            )
            RETURNING expires_at`),
        );
        if (opened === undefined) throw new Error("task proposal not written");
        return { outcome: "opened", expiresAt: new Date(opened.expires_at) };
      });
    },
  };
}
