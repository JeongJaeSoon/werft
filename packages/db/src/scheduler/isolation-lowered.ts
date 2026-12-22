import type { StructuredLogger } from "@werft-ai/observability";
import { and, desc, eq, ne } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { executions, launchPlans, workerLaunches } from "../schema.ts";
import { recordEvent, type SessionThreadNotices } from "../sessions/index.ts";
import type { OpenPlan } from "./launch-plans.ts";

/**
 * Tells that a launch ran at the standard level because the installation has
 * no highest one, when the plan it was reserved by says so. Written as the
 * launch is reserved, in its transaction.
 *
 * The session's own line is said once for a run of such launches: a session
 * that rests and launches again at the same level has the line already, and
 * one launched at the highest level in between starts a run. The agent's
 * admins are told in a direct message the outbox keeps to once per person.
 * That message never fails the reservation: a savepoint takes it back, and the
 * session's line stays.
 */
export async function announceLowered(
  tx: Database,
  notices: Pick<SessionThreadNotices, "enqueueIsolationLoweredDms">,
  plan: OpenPlan,
  logger?: StructuredLogger,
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
  if (before?.deviation !== "highest_unavailable") {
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
  if (plan.agentId === null) return;
  const agentId = plan.agentId;
  try {
    await tx.transaction((saved) =>
      notices.enqueueIsolationLoweredDms(saved, {
        sessionId: plan.sessionId,
        agentId,
      }),
    );
  } catch (error) {
    logger?.warn("Admins not told that a session ran at a lower level", {
      session_id: plan.sessionId,
      agent_id: agentId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
