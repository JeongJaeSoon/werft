import { permissionEffect } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import {
  lockWritePermission,
  readPermissionSources,
} from "../access-control/index.ts";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions, turns, workspacePermissionPolicies } from "../schema.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

/**
 * A change notification and a recovery pass may race. Lock only sessions
 * with a denied requester, then verify the turn, decision and intent again.
 */
export async function interruptRevokedTurns(
  db: Database,
  sources: ContinuationSources,
  workspaceId?: string,
) {
  const running = and(
    eq(turns.requesterKind, "user"),
    isNotNull(turns.attemptId),
    inArray(turns.status, OPEN_TURN_STATUSES),
  );
  const candidates = await db
    .select({
      sessionId: sessions.id,
      workspace: sessions.workspaceId,
      turnId: turns.id,
      userId: turns.requesterId,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        running,
        workspaceId
          ? eq(sessions.workspaceId, workspaceId)
          : inArray(
              sessions.workspaceId,
              db
                .select({ id: workspacePermissionPolicies.workspaceId })
                .from(workspacePermissionPolicies),
            ),
      ),
    );
  let stopped = 0;
  for (const { sessionId, workspace, turnId, userId } of candidates) {
    if (!workspace || !userId) continue;
    const rules = await readPermissionSources(db, workspace, userId);
    if (permissionEffect("session.submit", rules) !== "deny") continue;
    stopped += await db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(sessions)
        .where(
          and(eq(sessions.id, sessionId), eq(sessions.workspaceId, workspace)),
        )
        .for("update");
      if (!session) return 0;
      const [turn] = await tx
        .select({
          id: turns.id,
          sequence: turns.sequence,
          status: turns.status,
          attemptId: turns.attemptId,
        })
        .from(turns)
        .where(
          and(
            running,
            eq(turns.id, turnId),
            eq(turns.sessionId, sessionId),
            eq(turns.requesterId, userId),
          ),
        );
      if (
        !turn ||
        (await turnInterruptPending(tx, turn.id)) ||
        (await lockWritePermission(tx, workspace, userId, "session.submit"))
      )
        return 0;
      await interruptTurn(
        tx,
        {
          session,
          turn,
          principal: {},
          ownerId: session.ownerId,
          actor: null,
          at: await dbNow(tx),
        },
        sources,
      );
      return 1;
    });
  }
  return stopped;
}
