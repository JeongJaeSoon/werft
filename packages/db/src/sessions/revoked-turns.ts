import { TURN_PERMISSION_REVOKED_REASON } from "@werft-ai/contracts";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  linkedAccounts,
  pendingRequests,
  sessions,
  turns,
} from "../schema.ts";
import {
  submitterKey,
  submitterStands,
  submitterStandsIn,
} from "./cut-turn-retry.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { settleStatus } from "./session-events.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

const SUBMITTER_KINDS = ["user", "api_key"];

const askedBySubmitter = or(
  inArray(turns.requesterKind, SUBMITTER_KINDS),
  // One that carries on what a person or a key asked for.
  inArray(
    sql`${turns.requesterAuth} #>> '{root,requester_kind}'`,
    SUBMITTER_KINDS,
  ),
  and(isNull(turns.requesterKind), isNotNull(turns.actorId)),
);

const submitted = and(
  isNotNull(turns.attemptId),
  inArray(turns.status, OPEN_TURN_STATUSES),
  askedBySubmitter,
);

/**
 * Whether the person or key behind the attempt's newest turn could still ask
 * for it, for a credential lent before `interruptRevokedTurns` reaches the
 * turn or after it ended. True for a turn no person or key asked for.
 * `turnId` names one of its turns (`turns.id`) instead of the newest.
 */
export async function attemptAskerStands(
  db: Database,
  attempt: {
    sessionId: string;
    attemptId: string;
    workspaceId: string;
    agentId: string;
    turnId?: number;
  },
): Promise<boolean> {
  const [turn] = await db
    .select({
      actorId: turns.actorId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      bySubmitter: sql<boolean | null>`${askedBySubmitter}`,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, attempt.sessionId),
        eq(turns.attemptId, attempt.attemptId),
        attempt.turnId === undefined ? undefined : eq(turns.id, attempt.turnId),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  return (
    turn === undefined ||
    turn.bySubmitter !== true ||
    submitterStands(
      db,
      { id: attempt.sessionId, workspaceId: attempt.workspaceId },
      attempt.agentId,
      turn,
    )
  );
}

/**
 * Whether every person and key that asked this attempt for a turn could still
 * ask: what any of those turns left running is on the attempt's worker.
 */
export async function attemptAskersStand(
  tx: Database,
  attempt: {
    sessionId: string;
    attemptId: string;
    workspaceId: string;
    agentId: string | null;
  },
): Promise<boolean> {
  const asked = await tx
    .selectDistinct({
      actorId: turns.actorId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, attempt.sessionId),
        eq(turns.attemptId, attempt.attemptId),
        askedBySubmitter,
      ),
    );
  const session = { id: attempt.sessionId, workspaceId: attempt.workspaceId };
  const askers = new Map(
    asked.map((turn) => [submitterKey(attempt.workspaceId, turn), turn]),
  );
  for (const turn of askers.values()) {
    if (!(await submitterStands(tx, session, attempt.agentId, turn))) {
      return false;
    }
  }
  return true;
}

/**
 * Interrupts the running turns whose person or key could not ask for them
 * now, by what keeps a queued turn from being handed out. A turn an agent,
 * a routine or a bot asked for is not judged here, but one that carries a
 * person's request on is, by that person. Whoever asked for several
 * is judged once for all of them. A change notification and a recovery pass
 * may race: only a session whose requester no longer stands is locked, and
 * the turn, the judgement and the intent are read again under that lock.
 * A turn that fails is left to the next pass and the rest go on; the pass
 * then throws. What was asked through an account its person has since unlinked
 * is given up too where it is parked on an answer.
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
  for (const running of candidates) {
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
  for (const parked of await parkedOnUnlinked(db, { workspaceId })) {
    try {
      stopped += await giveUpIfUnlinked(db, sources, parked);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length} turns were not judged: ${String(failures[0])}`,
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
      (await submitterStands(tx, session, running.agentId, turn))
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

/**
 * The turns with an open parked request that were asked for through an account
 * its person has since unlinked themselves, by their own word or as what woke
 * the turn. An account Slack reported gone is not one: its person took nothing
 * back.
 */
function parkedOnUnlinked(
  db: Database,
  only: { workspaceId?: string | undefined; turnId?: number },
) {
  const asked = sql`coalesce(${turns.requesterAuth} #> '{root,requester_auth}', ${turns.requesterAuth})`;
  return db
    .selectDistinct({ id: turns.id, sessionId: turns.sessionId })
    .from(pendingRequests)
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .innerJoin(
      linkedAccounts,
      and(
        sql`${linkedAccounts.id}::text = ${asked} ->> 'linked_account_id'`,
        eq(linkedAccounts.status, "revoked"),
        eq(linkedAccounts.revokedReason, "unlinked"),
      ),
    )
    .where(
      and(
        isNull(pendingRequests.resolvedAt),
        isNotNull(pendingRequests.parkedAt),
        sql`${asked} ->> 'method' = 'slack_link'`,
        only.turnId === undefined ? undefined : eq(turns.id, only.turnId),
        only.workspaceId === undefined
          ? undefined
          : eq(linkedAccounts.workspaceId, only.workspaceId),
      ),
    );
}

function giveUpIfUnlinked(
  db: Database,
  sources: ContinuationSources,
  parked: { id: number; sessionId: string },
): Promise<number> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, parked.sessionId))
      .for("update");
    const [still] = await parkedOnUnlinked(tx, { turnId: parked.id });
    const [turn] = await tx.select().from(turns).where(eq(turns.id, parked.id));
    if (!session || !still || !turn) return 0;
    const at = await dbNow(tx);
    await interruptTurn(
      tx,
      {
        session,
        turn,
        principal: {},
        ownerId: session.ownerId,
        actor: null,
        at,
        reason: TURN_PERMISSION_REVOKED_REASON,
      },
      sources,
    );
    await settleStatus(tx, { sessionId: session.id, now: at });
    return 1;
  });
}
