import { AGENT_BUDGET_ZERO_REASON } from "@werft-ai/contracts";
import { eq } from "drizzle-orm";
import {
  recordWorkspaceStopRefusal,
  workspaceStopHolds,
} from "../access-control/index.ts";
import type { IdempotencyScope } from "../control-shared.ts";
import { agentBudgetIsZero } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents } from "../schema.ts";

/**
 * Whether the release's agent is paused or archived, or its budget is 0, read
 * under a share lock on the agent row so a pause or a budget saved later
 * waits for this acceptance, and one saved earlier is seen. Approval is not
 * read again: it is recorded once and never withdrawn, so what the service
 * saw cannot go stale.
 * An agent no one administers still starts: an admin names an admin
 * again from the console's ownerless list.
 */
export async function lockedNotRunnable(
  tx: Database,
  releaseId: string,
): Promise<"agent_inactive" | typeof AGENT_BUDGET_ZERO_REASON | null> {
  const [row] = await tx
    .select({
      status: agents.status,
      agentId: agents.id,
      workspaceId: agents.workspaceId,
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(agentReleases.id, releaseId))
    .limit(1)
    .for("share", { of: agents });
  if (row === undefined) return null;
  if (row.status !== "active") return "agent_inactive";
  return (await agentBudgetIsZero(tx, row.workspaceId, row.agentId))
    ? AGENT_BUDGET_ZERO_REASON
    : null;
}

/**
 * Whether the budget of the session's agent is 0, so an input or a resume
 * would launch a workspace only to have its first call refused. Read without
 * the agent's lock, which an emergency stop takes before the session's: a
 * budget set to 0 meanwhile stops the call instead.
 */
export async function agentBudgetRefusesSession(
  tx: Database,
  session: { agentReleaseId: string | null },
): Promise<boolean> {
  if (session.agentReleaseId === null) return false;
  const [agent] = await tx
    .select({ id: agents.id, workspaceId: agents.workspaceId })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(agentReleases.id, session.agentReleaseId));
  return (
    agent !== undefined &&
    (await agentBudgetIsZero(tx, agent.workspaceId, agent.id))
  );
}

/**
 * Whether the workspace's emergency stop refuses a session start, the
 * refusal on record on the workspace. The workspace's row, shared: an
 * emergency stop of the workspace writes it, so one that commits later
 * waits for this start and stops the session it made, and one before it is
 * read here.
 */
export async function workspaceStopRefusesStart(
  tx: Database,
  scope: IdempotencyScope,
  workspaceId: string | null | undefined,
): Promise<boolean> {
  if (!workspaceId || !(await workspaceStopHolds(tx, workspaceId, "share"))) {
    return false;
  }
  await recordWorkspaceStopRefusal(tx, {
    ownerId: scope.principal,
    actor: scope.actor,
    requestId: scope.requestId,
    operation: "create_session",
    target: { workspaceId },
    code: "AGENT_NOT_RUNNABLE",
  });
  return true;
}

/**
 * The refusal of an input to a session whose workspace is emergency-stopped:
 * nothing goes in, whatever surface the session has, and the refusal is on
 * record on the session. Answers its receipt's id, null when not stopped.
 */
export async function workspaceStopRefusesInput(
  tx: Database,
  scope: IdempotencyScope,
  session: { id: string; workspaceId: string | null },
): Promise<string | null> {
  if (!(await workspaceStopHolds(tx, session.workspaceId))) return null;
  return recordWorkspaceStopRefusal(tx, {
    ownerId: scope.principal,
    actor: scope.actor,
    requestId: scope.requestId,
    operation: "append_message",
    target: { sessionId: session.id },
    code: "FORBIDDEN",
  });
}
