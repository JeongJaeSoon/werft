import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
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
  executions,
  pendingRequests,
  sessions,
  turns,
} from "../schema.ts";
import { endOpenAttempts } from "./execution-gone.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { cancelQueuedInput } from "./recovery-control.ts";
import { wakeScheduler } from "./scheduler-wake.ts";
import { shareScopeOf } from "./session-projections.ts";

/** The surface's part in stopping what a departed person asked for. */
export type DepartedTurnsSurface = ContinuationSources & {
  queuedInputCancelled(tx: Database, sessionId: string): Promise<void>;
};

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
  const theirs = and(
    eq(turns.requesterKind, "user"),
    eq(turns.requesterId, input.userId),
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
        or(
          inArray(
            sessions.id,
            tx
              .select({ sessionId: turns.sessionId })
              .from(turns)
              .where(
                and(theirs, or(eq(turns.status, "queued"), running, parked)),
              ),
          ),
          exists(liveAttempt(sessions.executionId)),
        ),
      ),
    )
    .orderBy(asc(sessions.id))
    .for("update");

  let stopped = 0;
  for (const session of held) {
    const at = await dbNow(tx);
    const cancelled = await cancelQueuedInput(tx, {
      sessionId: session.id,
      terminalReason: "requester_disabled",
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
      await interruptTurn(
        tx,
        {
          session,
          turn,
          principal: input.principal,
          ownerId: session.ownerId,
          actor: input.actor,
          at,
        },
        surface,
      );
    }
    if (
      session.executionId !== null &&
      (await liveAttempt(session.executionId).limit(1)).length > 0
    ) {
      // The session lock fences dispatch and credential issuance while the
      // attempt is ended. The scheduler removes this generation on wake.
      await endOpenAttempts(tx, {
        executionId: session.executionId,
        endReason: "requester_disabled",
        now: at,
      });
      await tx
        .update(executions)
        .set({ desiredState: "terminated" })
        .where(eq(executions.id, session.executionId));
      await wakeScheduler(tx, "released");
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
