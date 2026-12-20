import { and, desc, eq, ne } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { executions, launchPlans, workerLaunches } from "../schema.ts";
import { recordEvent } from "../sessions/index.ts";
import type { OpenPlan } from "./launch-plans.ts";

/**
 * The session's own line that its worker was launched at the standard level
 * because the installation has no highest one. Written as the launch is
 * reserved, in its transaction. Said once for a run of such launches: a
 * session that rests and launches again at the same level has the line
 * already, and the one launched in between at its own level starts a run.
 */
export async function announceIsolationLowered(
  tx: Database,
  plan: OpenPlan,
): Promise<void> {
  if (plan.deviation !== "highest_unavailable") return;
  const [before] = await tx
    .select({ deviation: launchPlans.deviation })
    .from(executions)
    .innerJoin(workerLaunches, eq(workerLaunches.executionId, executions.id))
    .innerJoin(launchPlans, eq(launchPlans.id, workerLaunches.planId))
    .where(
      and(
        eq(executions.sessionId, plan.sessionId),
        ne(launchPlans.id, plan.id),
      ),
    )
    .orderBy(desc(executions.generation))
    .limit(1);
  if (before?.deviation === "highest_unavailable") return;
  await recordEvent(tx, {
    sessionId: plan.sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: "isolation_lowered",
      from: "highest",
      to: "standard",
      reason: "highest_unavailable",
    },
    turnRowId: null,
    now: await dbNow(tx),
  });
}
