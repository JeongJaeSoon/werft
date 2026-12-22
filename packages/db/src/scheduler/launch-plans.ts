import {
  DEFAULT_SECURITY_LEVEL,
  type IsolationDeviation,
  isolationDeviationSchema,
  securityLevelSchema,
  type WorkerRuntime,
  workerRuntimeSchema,
} from "@werft-ai/contracts";
import {
  type InstalledIsolation,
  type LaunchPlanRecord,
  lowestOf,
  type SchedulerStore,
  type SessionBudget,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  exists,
  isNull,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  launchPlans,
  sessions,
  unassignedSessions,
} from "../schema.ts";
import { awaitingLaunch } from "../sessions/index.ts";

/** A plan not yet used for a launch nor replaced by a newer one. */
const openPlan = and(
  isNull(launchPlans.workerLaunchId),
  isNull(launchPlans.supersededAt),
) as SQL;

const planOf = (sessionId: SQLWrapper | string, outcome: "launch" | "hold") =>
  exists(
    sql`(SELECT 1 FROM ${launchPlans}
      WHERE ${launchPlans.sessionId} = ${sessionId}
        AND ${openPlan}
        AND ${launchPlans.outcome} = ${outcome})`,
  );

/** The session has an open plan to launch. */
export const hasOpenLaunchPlan = (sessionId: SQLWrapper | string) =>
  planOf(sessionId, "launch");

/** The session has an open plan that holds it. */
export const heldByPlan = (sessionId: SQLWrapper | string) =>
  planOf(sessionId, "hold");

/**
 * The plan joined to `agents` was made for what the session and the
 * installation are now: the agent row's level (or the default, for a session
 * with no agent), the two runtimes the installation has, and its lowest level.
 */
function madeForInputs(installed: InstalledIsolation): SQL {
  return sql`(
    ${launchPlans.agentLevel} IS NOT DISTINCT FROM ${agents.securityLevel}
    AND (${agents.id} IS NOT NULL OR ${launchPlans.level} = ${DEFAULT_SECURITY_LEVEL})
    AND ${launchPlans.installedStandard} = ${installed.standard}
    AND ${launchPlans.installedHighest} = ${installed.highest}
    AND ${launchPlans.installedLowest} = ${lowestOf(installed)}
  )`;
}

export type OpenPlan = {
  id: string;
  sessionId: string;
  agentId: string | null;
  runtime: WorkerRuntime;
  deviation: IsolationDeviation | null;
};

/**
 * The session's open plan, locked, when it says launch and was made for the
 * agent's level and the installation as they stand: `null` otherwise, and the
 * session is not reserved for. Read inside the reservation, so a plan made
 * before the agent was raised, or for another installation, is never used.
 * The session row is locked by then; the plan row is locked after it, as the
 * writer of a plan does.
 */
export async function takeOpenLaunchPlan(
  tx: Database,
  input: { sessionId: string; installed: InstalledIsolation },
): Promise<OpenPlan | null> {
  const [plan] = await tx
    .select({
      id: launchPlans.id,
      sessionId: launchPlans.sessionId,
      agentId: launchPlans.agentId,
      runtime: launchPlans.runtime,
      deviation: launchPlans.deviation,
    })
    .from(launchPlans)
    .innerJoin(sessions, eq(sessions.id, launchPlans.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(
      and(
        eq(launchPlans.sessionId, input.sessionId),
        openPlan,
        eq(launchPlans.outcome, "launch"),
        madeForInputs(input.installed),
      ),
    )
    .for("update", { of: launchPlans });
  if (!plan) return null;
  // A plan that launches names a runtime: the table's CHECK holds it.
  return {
    ...plan,
    runtime: workerRuntimeSchema.parse(plan.runtime),
    deviation:
      plan.deviation === null
        ? null
        : isolationDeviationSchema.parse(plan.deviation),
  };
}

/**
 * Closes a plan taken by `takeOpenLaunchPlan` for the launch it was used for,
 * and starts that launch's record.
 */
export async function useLaunchPlan(
  tx: Database,
  plan: Pick<OpenPlan, "id" | "runtime">,
  launch: { executionId: string; generation: number; image: string },
  installed: InstalledIsolation,
): Promise<void> {
  await tx
    .update(launchPlans)
    .set({
      workerLaunchId: launch.executionId,
      generation: launch.generation,
      image: launch.image,
      runtimeClassName:
        plan.runtime === "default"
          ? null
          : (installed.runtimeClassNames?.[plan.runtime] ?? null),
    })
    .where(eq(launchPlans.id, plan.id));
}

const sameJudgment = (
  open: typeof launchPlans.$inferSelect,
  plan: LaunchPlanRecord,
) =>
  open.outcome === plan.outcome &&
  open.level === plan.level &&
  open.runtime === plan.runtime &&
  open.deviation === plan.deviation &&
  open.decidedBy === plan.decidedBy &&
  open.agentLevel === plan.agentLevel &&
  open.installedStandard === plan.installed.standard &&
  open.installedHighest === plan.installed.highest &&
  open.installedLowest === lowestOf(plan.installed);

/** The scheduler store's part that reads and writes launch plans. */
export function launchPlanStore(
  db: Database,
  budgetNow: () => Promise<SessionBudget>,
): Pick<SchedulerStore, "sessionsToPlan" | "recordLaunchPlan"> {
  return {
    async sessionsToPlan({ installed, limit }) {
      const rows = await db
        .select({
          sessionId: sessions.id,
          workspaceId: sessions.workspaceId,
          agentId: agentReleases.agentId,
          agentLevel: agents.securityLevel,
        })
        .from(unassignedSessions)
        .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
        .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
        .leftJoin(agents, eq(agents.id, agentReleases.agentId))
        .leftJoin(
          launchPlans,
          and(eq(launchPlans.sessionId, sessions.id), openPlan),
        )
        .where(
          and(
            awaitingLaunch(db, await budgetNow()),
            or(
              isNull(launchPlans.id),
              sql`NOT ${madeForInputs(installed)}`,
              // A hold an earlier rule wrote: with a standard runtime and a
              // lowest level below highest the rule no longer holds, though
              // none of the inputs changed.
              installed.standard && lowestOf(installed) !== "highest"
                ? eq(launchPlans.outcome, "hold")
                : undefined,
            ),
          ),
        )
        .orderBy(asc(unassignedSessions.signaledAt))
        .limit(limit);
      return rows.map((row) => ({
        ...row,
        agentLevel:
          row.agentLevel === null
            ? null
            : securityLevelSchema.parse(row.agentLevel),
      }));
    },

    async recordLaunchPlan(plan) {
      const budget = await budgetNow();
      return db.transaction(async (tx) => {
        // The session row first, then the plan rows: a reservation locks them
        // in that order too. Re-read under the lock, so a session cancelled
        // or launched since it was listed gets no plan.
        const [waiting] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, plan.sessionId),
              awaitingLaunch(tx, budget),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(unassignedSessions)
                  .where(eq(unassignedSessions.sessionId, sessions.id)),
              ),
            ),
          )
          .for("update", { skipLocked: true });
        if (!waiting) return "skipped";
        const [open] = await tx
          .select()
          .from(launchPlans)
          .where(and(eq(launchPlans.sessionId, plan.sessionId), openPlan))
          .for("update");
        if (open && sameJudgment(open, plan)) return "unchanged";
        if (open) {
          await tx
            .update(launchPlans)
            .set({ supersededAt: sql`now()` })
            .where(eq(launchPlans.id, open.id));
        }
        await tx.insert(launchPlans).values({
          sessionId: plan.sessionId,
          workspaceId: plan.workspaceId,
          agentId: plan.agentId,
          outcome: plan.outcome,
          level: plan.level,
          runtime: plan.runtime,
          deviation: plan.deviation,
          decidedBy: plan.decidedBy,
          agentLevel: plan.agentLevel,
          installedStandard: plan.installed.standard,
          installedHighest: plan.installed.highest,
          installedLowest: lowestOf(plan.installed),
        });
        return "written";
      });
    },
  };
}
