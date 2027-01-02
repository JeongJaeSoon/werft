import {
  ACTOR_INACTIVE,
  OUTRANKED,
  type RoutineAudit,
  type RoutinePlace,
  type RoutineRight,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  holdsRight,
  lockedRole,
  lockWritePermission,
  routineTalkOpen,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type Refusal = "actor_inactive" | "outranked";

/**
 * Whether a person still holds what they were let save a routine of the agent
 * by. Their account, role and place in the agent's teams are held, so a change
 * of them waits for this transaction or is seen here. Taken before the agent's
 * row is share-locked, which this may lock more strongly.
 */
export async function lostRight(
  tx: Database,
  at: { workspaceId: string; agentId: string; userId: string | null },
  rights: readonly RoutineRight[],
): Promise<Refusal | null> {
  const { workspaceId, agentId, userId } = at;
  if (userId === null) return "actor_inactive";
  const role = await lockedRole(tx, workspaceId, userId);
  if (role === null) return "actor_inactive";
  for (const action of rights) {
    const holds =
      action === "session.submit"
        ? await lockWritePermission(tx, workspaceId, userId, action)
        : await holdsRight(tx, workspaceId, userId, { role, action, agentId });
    if (!holds) return "outranked";
  }
  return null;
}

/** Refuses a console change of a routine whose person lost the right to it. */
export async function requireRights(
  tx: Database,
  { principal, rights }: RoutineAudit,
  agentId: string,
): Promise<void> {
  if (rights === undefined) return;
  const lost = await lostRight(
    tx,
    {
      workspaceId: principal.ownerId,
      agentId,
      userId: principal.actor?.userId ?? null,
    },
    rights,
  );
  if (lost !== null) {
    throw lost === "outranked" ? OUTRANKED() : ACTOR_INACTIVE();
  }
}

/**
 * Refuses a routine's runs in a team's talk its person may not write in: one
 * of another team than manages the agent now, or none of their own. Asked with
 * the agent's row held, so its team stays as read here.
 */
export async function requireTalkWriter(
  tx: Database,
  agentId: string,
  { talk }: RoutinePlace,
): Promise<void> {
  if (talk === null) return;
  const open = rowsOf(
    await tx.execute(
      sql`SELECT 1 WHERE ${routineTalkOpen(tx, {
        agentId: sql`${agentId}::uuid`,
        teamId: sql`${talk.teamId}::uuid`,
        byUserId: sql`${talk.byUserId}::uuid`,
      })}`,
    ),
  );
  if (open.length === 0) throw OUTRANKED();
}
