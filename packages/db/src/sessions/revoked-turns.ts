import {
  ENDED_ATTEMPT_STATES,
  TURN_PERMISSION_REVOKED_REASON,
} from "@werft-ai/contracts";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  attempts,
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
 * The ended turns of the attempt, by sequence, whose person or key could not
 * ask for them now, while another of its turns is open: what they left running
 * stops without that one. None once no turn is open, as the worker then hears
 * it on its poll (`worker-change.ts`).
 */
export async function workOfGoneAskers(
  db: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
): Promise<string[]> {
  const ran = await db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      bySubmitter: sql<boolean | null>`${askedBySubmitter}`,
      actorId: turns.actorId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      workspaceId: sessions.workspaceId,
      agentId: agentReleases.agentId,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.attemptId, attemptId)));
  const open = (turn: { status: string }) =>
    OPEN_TURN_STATUSES.includes(turn.status);
  if (!ran.some(open)) return [];
  const askers = new Map<string, (typeof ran)[number][]>();
  for (const turn of ran) {
    if (open(turn) || turn.bySubmitter !== true) continue;
    const key = submitterKey(turn.workspaceId, turn);
    askers.set(key, [...(askers.get(key) ?? []), turn]);
  }
  const gone: string[] = [];
  for (const asked of askers.values()) {
    const [turn] = asked;
    if (!turn) continue;
    const session = { id: sessionId, workspaceId: turn.workspaceId };
    if (await submitterStands(db, session, turn.agentId, turn)) continue;
    gone.push(...asked.map(({ sequence }) => String(sequence)));
  }
  return gone;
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
 * is given up too where it is parked on an answer. Every live worker is
 * marked to save and go, or no longer to, by whether all who asked it for a
 * turn could ask now (`markAskersGone`): that is no turn in the count.
 */
export async function interruptRevokedTurns(
  db: Database,
  sources: ContinuationSources,
  workspaceId?: string,
) {
  const inWorkspace = workspaceId
    ? eq(sessions.workspaceId, workspaceId)
    : isNotNull(sessions.workspaceId);
  const asker = {
    sessionId: sessions.id,
    workspaceId: sessions.workspaceId,
    agentId: agentReleases.agentId,
    actorId: turns.actorId,
    requesterKind: turns.requesterKind,
    requesterId: turns.requesterId,
    requesterAuth: turns.requesterAuth,
  };
  const running = await db
    .select({ ...asker, id: turns.id })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(and(submitted, inWorkspace));
  const served = await db
    .selectDistinct({
      ...asker,
      attemptId: attempts.id,
      marked: sql<boolean>`${attempts.stopAskedAt} IS NOT NULL`,
    })
    .from(attempts)
    .innerJoin(
      turns,
      and(
        eq(turns.sessionId, attempts.sessionId),
        eq(turns.attemptId, attempts.id),
      ),
    )
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(
      and(
        notInArray(attempts.state, ENDED_ATTEMPT_STATES),
        askedBySubmitter,
        inWorkspace,
      ),
    );
  type Asked = Omit<(typeof running)[number], "id"> & {
    turnIds: number[];
    attemptIds: string[];
  };
  const bySubmitter = new Map<string, Map<string, Asked>>();
  const askedIn = (row: Omit<(typeof running)[number], "id">): Asked => {
    const key = submitterKey(row.workspaceId, row);
    const inSessions = bySubmitter.get(key) ?? new Map<string, Asked>();
    bySubmitter.set(key, inSessions);
    const asked = inSessions.get(row.sessionId) ?? {
      ...row,
      turnIds: [],
      attemptIds: [],
    };
    inSessions.set(row.sessionId, asked);
    return asked;
  };
  for (const { id, ...row } of running) askedIn(row).turnIds.push(id);
  const workers = new Map<string, Worker & { marked: boolean }>();
  for (const { attemptId, marked, ...row } of served) {
    askedIn(row).attemptIds.push(attemptId);
    const { sessionId, agentId } = row;
    workers.set(attemptId, { attemptId, sessionId, agentId, marked });
  }
  let stopped = 0;
  const failures: unknown[] = [];
  const gone = new Set<string>();
  for (const inSessions of bySubmitter.values()) {
    const all = [...inSessions.values()];
    const [first] = all;
    if (!first) continue;
    // Unread for all of them, each is judged on its own below.
    const standing = await submitterStandsIn(
      db,
      first.workspaceId,
      first,
      all,
    ).catch(() => null);
    for (const asked of all) {
      const { sessionId: id, agentId, turnIds, attemptIds } = asked;
      let stands: boolean;
      try {
        stands = standing
          ? standing.has(id)
          : await submitterStands(db, { ...asked, id }, agentId, asked);
      } catch (error) {
        failures.push(error);
        continue;
      }
      if (stands) continue;
      for (const attemptId of attemptIds) gone.add(attemptId);
      for (const turnId of turnIds) {
        try {
          const turn = { id: turnId, sessionId: id, agentId };
          stopped += await interruptIfRevoked(db, sources, turn);
        } catch (error) {
          failures.push(error);
        }
      }
    }
  }
  for (const { marked, ...worker } of workers.values()) {
    if (gone.has(worker.attemptId) === marked) continue;
    try {
      await markAskersGone(db, worker);
    } catch (error) {
      failures.push(error);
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

type Worker = { attemptId: string; sessionId: string; agentId: string | null };

/**
 * Marks a live worker to save and go when someone who asked it for a turn
 * could not ask now, and takes the mark back once all of them may again. From
 * the mark on its calls are refused whenever none of its turns is open
 * (`egressStopped`), whatever the session does meanwhile. The worker itself is
 * told on a poll: no turn on the mark says that it has not been yet
 * (`worker-change.ts`).
 */
function markAskersGone(
  db: Database,
  { attemptId, sessionId, agentId }: Worker,
): Promise<void> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select({ id: sessions.id, workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("update");
    if (!session?.workspaceId) return;
    const { workspaceId } = session;
    const gone = !(await attemptAskersStand(tx, {
      sessionId,
      attemptId,
      workspaceId,
      agentId,
    }));
    await tx
      .update(attempts)
      .set({ stopAskedAt: gone ? DB_NOW : null, stopAskedTurnId: null })
      .where(
        and(
          eq(attempts.id, attemptId),
          notInArray(attempts.state, ENDED_ATTEMPT_STATES),
          gone ? isNull(attempts.stopAskedAt) : isNotNull(attempts.stopAskedAt),
        ),
      );
  });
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
