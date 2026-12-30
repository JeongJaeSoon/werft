import {
  ENDED_ATTEMPT_STATES,
  TURN_REQUESTER_DISABLED_REASON,
} from "@werft-ai/contracts";
import type { receiptActorOf } from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  pendingRequests,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { retireOffboardedAttempt } from "./execution-gone.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { cancelQueuedInput } from "./recovery-control.ts";
import { settleStatus } from "./session-events.ts";
import { shareScopeOf } from "./session-projections.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

/** The surface's part in stopping what a departed person asked for. */
export type DepartedTurnsSurface = ContinuationSources &
  OutsideStopParticipation & {
    queuedInputCancelled(tx: Database, sessionId: string): Promise<void>;
  };

/** What `userId` asked for that is still going, as the reads below ask it. */
function askedWork(tx: Database, userId: string) {
  const theirs = and(
    eq(turns.requesterKind, "user"),
    eq(turns.requesterId, userId),
  );
  const parked = exists(
    tx
      .select({ turnId: pendingRequests.turnId })
      .from(pendingRequests)
      .where(
        and(
          eq(pendingRequests.turnId, turns.id),
          isNotNull(pendingRequests.parkedAt),
          isNull(pendingRequests.settledAt),
        ),
      ),
  );
  const running = inArray(turns.status, OPEN_TURN_STATUSES);
  // An idle attempt can still run processes started by an earlier turn.
  const liveAttempt = (executionId: typeof sessions.executionId | string) =>
    tx
      .select({ id: attempts.id })
      .from(attempts)
      .innerJoin(turns, and(eq(turns.attemptId, attempts.id), theirs))
      .where(
        and(
          eq(attempts.executionId, executionId),
          notInArray(attempts.state, ENDED_ATTEMPT_STATES),
        ),
      );
  const sessionHasSome = or(
    inArray(
      sessions.id,
      tx
        .select({ sessionId: turns.sessionId })
        .from(turns)
        .where(and(theirs, or(eq(turns.status, "queued"), running, parked))),
    ),
    exists(liveAttempt(sessions.executionId)),
  );
  return { theirs, parked, running, liveAttempt, sessionHasSome };
}

/**
 * Locks every session that ending `userId`'s access touches, once and in id
 * order: those `stopRequesterTurns` and `markAwaitingTakeover` take, and those
 * a wait of theirs is in. Ahead of all else that ends with it.
 */
export async function holdDepartedSessions(
  tx: Database,
  userId: string,
  workspaceId: string | null,
): Promise<void> {
  await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        workspaceId === null
          ? undefined
          : eq(sessions.workspaceId, workspaceId),
        ne(sessions.admissionState, "closed"),
        or(
          askedWork(tx, userId).sessionHasSome,
          and(
            eq(sessions.createdByUserId, userId),
            sql`${shareScopeOf("sessions")} = 'private'`,
          ),
          sql`${sessions.id} IN (
            SELECT w.session_id FROM agent_waits w
            WHERE w.state <> 'ended' AND (
              (w.asked_by_kind = 'user' AND w.asked_by_id = ${userId})
              OR (w.asked_by_kind = 'slack_user' AND w.asked_by_id IN (
                SELECT la.external_user_id FROM linked_accounts la
                WHERE la.user_id = ${userId}::uuid AND la.provider = 'slack'
                  AND la.status = 'active')))
            UNION ALL
            SELECT cw.session_id FROM mcp_connection_waits cw
            WHERE cw.requester_user_id = ${userId}::uuid
              AND cw.state IN ('waiting', 'going_on'))`,
        ),
      ),
    )
    .orderBy(asc(sessions.id))
    .for("update");
}

/**
 * Stops the turns `userId` asked for, in any session: queued ones are
 * cancelled, running ones interrupted and parked ones given up. An attempt
 * that ran one of their turns is retired. `workspaceId` null means every workspace
 * the account is in. Returns how many turns it stopped.
 */
export async function stopRequesterTurns(
  tx: Database,
  input: {
    userId: string;
    workspaceId: string | null;
    sessionId?: string;
    principal: { requestId?: string | null };
    // null: no person is acting.
    actor: ReturnType<typeof receiptActorOf> | null;
  },
  surface: DepartedTurnsSurface,
): Promise<number> {
  const { theirs, parked, running, liveAttempt, sessionHasSome } = askedWork(
    tx,
    input.userId,
  );
  // Locked in id order, like every transaction that holds several sessions.
  const held = await tx
    .select()
    .from(sessions)
    .where(
      and(
        input.workspaceId === null
          ? undefined
          : eq(sessions.workspaceId, input.workspaceId),
        input.sessionId === undefined
          ? undefined
          : eq(sessions.id, input.sessionId),
        ne(sessions.admissionState, "closed"),
        sessionHasSome,
      ),
    )
    .orderBy(asc(sessions.id))
    .for("update");

  let stopped = 0;
  for (const session of held) {
    const at = await dbNow(tx);
    const cancelled = await cancelQueuedInput(tx, {
      sessionId: session.id,
      terminalReason: TURN_REQUESTER_DISABLED_REASON,
      error: {
        code: "CONTROL_SUPERSEDED",
        message: "cancelled because the person who asked for it was disabled",
      },
      now: at,
      requestedBy: input.userId,
    });
    if (cancelled.length > 0) {
      await surface.queuedInputCancelled(tx, session.id);
    }
    const open = await tx
      .select({
        id: turns.id,
        sequence: turns.sequence,
        status: turns.status,
        attemptId: turns.attemptId,
      })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, session.id),
          theirs,
          // A running turn with no attempt has nothing that polls for control.
          or(and(running, isNotNull(turns.attemptId)), parked),
        ),
      )
      .orderBy(asc(turns.sequence));
    for (const turn of open) {
      // One asked to stop already does, for whoever asked first.
      if (await turnInterruptPending(tx, turn.id)) continue;
      await interruptTurn(
        tx,
        {
          session,
          turn,
          principal: input.principal,
          ownerId: session.ownerId,
          actor: input.actor,
          at,
          reason: TURN_REQUESTER_DISABLED_REASON,
        },
        surface,
      );
    }
    if (session.executionId !== null) {
      const [attempt] = await liveAttempt(session.executionId).limit(1);
      if (attempt !== undefined) {
        const [active] = await tx
          .select({
            requesterKind: turns.requesterKind,
            requesterId: turns.requesterId,
          })
          .from(turns)
          .where(and(eq(turns.attemptId, attempt.id), running))
          .limit(1);
        if (active === undefined) {
          await retireOffboardedAttempt(tx, session.executionId, at);
        } else {
          const theirTurn =
            active.requesterKind === "user" &&
            active.requesterId === input.userId;
          const deadline = sql`${at.toISOString()}::timestamptz + interval '10 seconds'`;
          await tx
            .update(attempts)
            .set({
              state: "draining",
              retireAfterTurn: true,
              ...(theirTurn
                ? {
                    retireDeadline: sql`LEAST(${attempts.retireDeadline}, ${deadline})`,
                    leaseExpiresAt: sql`LEAST(${attempts.leaseExpiresAt}, ${deadline})`,
                  }
                : {}),
            })
            .where(eq(attempts.id, attempt.id));
          if (theirTurn) {
            await tx
              .update(workerCredentials)
              .set({
                expiresAt: sql`LEAST(${workerCredentials.expiresAt}, ${deadline})`,
              })
              .where(eq(workerCredentials.attemptId, attempt.id));
          }
        }
      }
    }
    await settleStatus(tx, { sessionId: session.id, now: at });
    const first = open[0]?.id ?? cancelled[0]?.id;
    if (first !== undefined) {
      await surface.stoppedOutside(tx, {
        sessionId: session.id,
        kind: "stopped",
        actorUserId: null,
        key: `departed:${first}`,
      });
    }
    stopped += cancelled.length + open.length;
  }
  return stopped;
}

/**
 * For upgrades: disabling a member used to mark sessions others can reach for
 * takeover too. Clears those marks, after stopping what the departed person
 * had asked for there, which only the mark held back. Returns how many
 * sessions it released.
 */
export async function releaseSharedTakeoverMarks(
  db: Database,
  surface: DepartedTurnsSurface,
): Promise<number> {
  const marked = and(
    isNotNull(sessions.takeoverRequiredAt),
    sql`${shareScopeOf("sessions")} <> 'private'`,
  );
  const found = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(marked)
    .orderBy(asc(sessions.id));
  let released = 0;
  for (const { id } of found) {
    released += await db.transaction(async (tx) => {
      const [session] = await tx
        .select({ createdByUserId: sessions.createdByUserId })
        .from(sessions)
        .where(and(eq(sessions.id, id), marked))
        .for("update");
      if (!session) return 0;
      if (session.createdByUserId) {
        await stopRequesterTurns(
          tx,
          {
            userId: session.createdByUserId,
            workspaceId: null,
            sessionId: id,
            principal: {},
            actor: null,
          },
          surface,
        );
      }
      await tx
        .update(sessions)
        .set({ takeoverRequiredAt: null, updatedAt: new Date() })
        .where(eq(sessions.id, id));
      return 1;
    });
  }
  return released;
}
