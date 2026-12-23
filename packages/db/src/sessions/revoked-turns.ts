import {
  ROOTED_REQUESTER_METHODS,
  TURN_PERMISSION_REVOKED_REASON,
} from "@werft-ai/contracts";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentReleases, sessions, turns } from "../schema.ts";
import {
  submitterKey,
  submitterStands,
  submitterStandsIn,
} from "./cut-turn-retry.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { standingRequesterOf } from "./request-places.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

const SUBMITTER_KINDS = ["user", "api_key"];

const submitted = and(
  isNotNull(turns.attemptId),
  inArray(turns.status, OPEN_TURN_STATUSES),
  or(
    inArray(turns.requesterKind, SUBMITTER_KINDS),
    // A push follow-up, or a turn a wait woke, of a person's or a key's.
    and(
      inArray(sql`${turns.requesterAuth} ->> 'method'`, [
        ...ROOTED_REQUESTER_METHODS,
      ]),
      inArray(
        sql`${turns.requesterAuth} #>> '{root,requester_kind}'`,
        SUBMITTER_KINDS,
      ),
    ),
    and(isNull(turns.requesterKind), isNotNull(turns.actorId)),
  ),
);

/**
 * Interrupts the running turns whose person or key could not ask for them
 * now, by what keeps a queued turn from being handed out. A turn an agent,
 * a routine or a bot asked for is not judged here, but one that carries a
 * person's request on is, by that person. Whoever asked for several
 * is judged once for all of them. A change notification and a recovery pass
 * may race: only a session whose requester no longer stands is locked, and
 * the turn, the judgement and the intent are read again under that lock.
 * A turn that fails is left to the next pass and the rest go on; the pass
 * then throws.
 */
export async function interruptRevokedTurns(
  db: Database,
  sources: ContinuationSources,
  workspaceId?: string,
) {
  const candidates = await db
    .select({
      id: turns.id,
      sessionId: sessions.id,
      workspaceId: sessions.workspaceId,
      agentId: agentReleases.agentId,
      actorId: turns.actorId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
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
  const bySubmitter = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const running = { ...candidate, ...standingRequesterOf(candidate) };
    const key = submitterKey(running.workspaceId, running);
    bySubmitter.set(key, [...(bySubmitter.get(key) ?? []), running]);
  }
  let stopped = 0;
  const failures: unknown[] = [];
  for (const asked of bySubmitter.values()) {
    const [first] = asked;
    if (!first) continue;
    // Unread for all of them, each is judged on its own below.
    const standing = await submitterStandsIn(
      db,
      first.workspaceId,
      first,
      asked,
    ).catch(() => null);
    for (const running of asked) {
      try {
        const { sessionId: id, agentId } = running;
        const stands = standing
          ? standing.has(id)
          : await submitterStands(db, { ...running, id }, agentId, running);
        if (!stands) stopped += await interruptIfRevoked(db, sources, running);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length} running turns were not judged: ${String(failures[0])}`,
    );
  }
  return stopped;
}

function interruptIfRevoked(
  db: Database,
  sources: ContinuationSources,
  running: { id: number; sessionId: string; agentId: string | null },
): Promise<number> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, running.sessionId))
      .for("update");
    if (!session) return 0;
    const [turn] = await tx
      .select()
      .from(turns)
      .where(and(submitted, eq(turns.id, running.id)));
    if (
      !turn ||
      (await turnInterruptPending(tx, turn.id)) ||
      (await submitterStands(
        tx,
        session,
        running.agentId,
        standingRequesterOf(turn),
      ))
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
