import { TURN_PERMISSION_REVOKED_REASON } from "@werft-ai/contracts";
import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentReleases, sessions, turns } from "../schema.ts";
import { submitterStands } from "./cut-turn-retry.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

/**
 * Interrupts the running turns whose person or key could not ask for them
 * now, by what keeps a queued turn from being handed out. A turn an agent,
 * a routine or a bot asked for is not judged here. A change notification and
 * a recovery pass may race: only a session whose requester no longer stands
 * is locked, and the turn, the judgement and the intent are read again
 * under that lock.
 */
export async function interruptRevokedTurns(
  db: Database,
  sources: ContinuationSources,
  workspaceId?: string,
) {
  const submitted = and(
    isNotNull(turns.attemptId),
    inArray(turns.status, OPEN_TURN_STATUSES),
    or(
      inArray(turns.requesterKind, ["user", "api_key"]),
      and(isNull(turns.requesterKind), isNotNull(turns.actorId)),
    ),
  );
  const candidates = await db
    .select({ session: sessions, turn: turns, agentId: agentReleases.agentId })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(
      and(
        submitted,
        workspaceId
          ? eq(sessions.workspaceId, workspaceId)
          : isNotNull(sessions.workspaceId),
      ),
    );
  let stopped = 0;
  for (const { session: seen, turn: running, agentId } of candidates) {
    if (await submitterStands(db, seen, agentId, running)) continue;
    stopped += await db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(sessions)
        .where(eq(sessions.id, seen.id))
        .for("update");
      if (!session) return 0;
      const [turn] = await tx
        .select()
        .from(turns)
        .where(and(submitted, eq(turns.id, running.id)));
      if (
        !turn ||
        (await turnInterruptPending(tx, turn.id)) ||
        (await submitterStands(tx, session, agentId, turn))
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
          reason: TURN_PERMISSION_REVOKED_REASON,
        },
        sources,
      );
      return 1;
    });
  }
  return stopped;
}
