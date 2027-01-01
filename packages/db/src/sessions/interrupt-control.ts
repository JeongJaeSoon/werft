import { randomUUID } from "node:crypto";
import {
  type ControlAcceptedResponse,
  type PlatformInterruptReason,
  terminalTurnStatusSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  InterruptTurnInput,
  InterruptTurnResult,
  TurnInterrupts,
} from "@werft-ai/platform";
import { receiptActorOf } from "@werft-ai/platform";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { lockSessionWriter } from "../access-control/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import {
  controlReplay,
  findIdempotent,
  type IdempotencyScope,
  lockIdempotencyScope,
  OPEN_TURN_STATUSES,
  parseTurnSequence,
} from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  controlIntents,
  pendingRequests,
  sessionStops,
  sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import { backgroundWorkOf } from "./background-stop.ts";
import { endingReplay } from "./control-locks.ts";
import {
  type ControlResultEvent,
  logControlResult,
} from "./control-observability.ts";
import { cancelGoingOn, goingOnFrom } from "./going-on.ts";
import type {
  AccountWaitsParticipation,
  HandingSessionParticipation,
  RemindersParticipation,
} from "./handed-participation.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import {
  type ContinuationSources,
  closeParkedGroup,
  goesOnWithWaiting,
} from "./parked-group.ts";
import { cancelParkedRequests } from "./pending-requests.ts";
import {
  insertIdempotencyKey,
  insertReceipt,
  principalReceipt,
} from "./receipt-writes.ts";
import { announceInputWaitEnded, inputWaitBefore } from "./session-events.ts";
import { refuseWithoutSources } from "./source-participation.ts";
import { settleRest } from "./taken-along.ts";
import { interruptReceiptResult } from "./turn-interrupts.ts";

const INTERRUPT = "interrupt";

/**
 * Whether the stop of this person's asked for under this key stopped that turn.
 * Else the key says nothing: it is unique among interrupts alone, so the row of
 * one is kept under its receipt's.
 */
async function stopHolds(
  tx: Database,
  stop: { sessionId: string; runningTurnId: string; askedBy: string | null },
  idempotencyKey: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ kind: sessionStops.kind })
    .from(sessionStops)
    .where(
      and(
        eq(sessionStops.sessionId, stop.sessionId),
        eq(sessionStops.idempotencyKey, idempotencyKey),
        eq(sessionStops.kind, "stop"),
        eq(sessionStops.runningTurnId, stop.runningTurnId),
        stop.askedBy === null
          ? isNull(sessionStops.askedBy)
          : eq(sessionStops.askedBy, stop.askedBy),
        or(isNotNull(sessionStops.heldBy), isNotNull(sessionStops.ownInputOf)),
      ),
    );
  return row !== undefined;
}

/**
 * Interrupts an open turn or the work an ended one left running, or gives up
 * the resume an ended one is parked for, and returns the receipt. The caller
 * holds the session's row lock and has checked that an open turn has an
 * attempt.
 */
export async function interruptTurn(
  tx: Database,
  input: {
    session: typeof sessions.$inferSelect;
    turn: {
      id: number;
      sequence: number;
      status: string;
      attemptId: string | null;
    };
    principal: { requestId?: string | null };
    ownerId: string;
    actor: ReturnType<typeof receiptActorOf> | null;
    at: Date;
    /** Kept on the receipt until the turn ends, which then ends as it. */
    reason?: PlatformInterruptReason;
    /**
     * The caller may stop a running turn but not control the session: an
     * ended turn's requests, and the resume they wait for, stay.
     */
    keepParked?: boolean;
    /** The turn has ended and left work running, which this stops. */
    leftWork?: boolean;
  },
  sources: ContinuationSources,
): Promise<string> {
  const { session, turn, actor, at } = input;
  const sessionId = session.id;
  const open = OPEN_TURN_STATUSES.includes(turn.status) || input.leftWork;
  const receiptId = randomUUID();
  await insertReceipt(
    tx,
    principalReceipt(input.principal, {
      id: receiptId,
      ownerId: input.ownerId,
      actor,
      operation: INTERRUPT,
      targetRef: {
        session_id: sessionId,
        turn_id: String(turn.sequence),
        request_id: null,
      },
      status: open ? "accepted" : "succeeded",
      // A turn that already ended answers at once, naming how it ended.
      result: open
        ? input.reason
          ? { reason: input.reason }
          : null
        : interruptReceiptResult(
            turn.sequence,
            terminalTurnStatusSchema.parse(turn.status),
            false,
          ),
      createdAt: at,
      updatedAt: at,
    }),
  );
  const waitingBefore = await inputWaitBefore(tx, session, at);
  if (open) {
    await tx.insert(controlIntents).values({
      id: randomUUID(),
      sessionId,
      kind: INTERRUPT,
      targetTurnId: turn.id,
      attemptId: turn.attemptId,
      receiptId,
      issuedAt: at,
    });
    // An answer given from here on would reach a turn that is being
    // stopped; the requests close now, and the worker cancels the
    // callbacks it still holds.
    await tx
      .update(pendingRequests)
      .set({ resolvedAt: at })
      .where(
        and(
          eq(pendingRequests.turnId, turn.id),
          isNull(pendingRequests.resolvedAt),
        ),
      );
  } else if (!input.keepParked) {
    // A parked turn has already ended; interrupting it gives up the
    // resume its requests wait for. Once it is carried on, its
    // answers and grants may already be with a worker: the turn
    // carrying it on is the one to interrupt.
    const [carried] = await tx
      .select({ turnId: turnContinuations.turnId })
      .from(turnContinuations)
      .where(eq(turnContinuations.parkedTurnId, turn.id))
      .limit(1);
    if (!carried) {
      await cancelParkedRequests(tx, { sessionId, turnRowId: turn.id }, at);
      // Closing a group may queue a resume; a workspace being removed
      // takes none.
      if (
        !(
          session.admissionState === "paused" &&
          session.workspaceReclaimId !== null
        )
      ) {
        await closeParkedGroup(
          tx,
          session,
          { by: "interrupt", at, actor },
          sources,
        );
      }
    }
  }
  await announceInputWaitEnded(tx, {
    sessionId,
    waitingBefore,
    turnRowId: turn.id,
    at,
  });
  return receiptId;
}

/**
 * The interrupts, with the surface's part in what a parked turn another
 * group carries on is stored with. Refused without it.
 */
export function createPostgresTurnInterrupts(
  db: Database,
  sources: ContinuationSources &
    OutsideStopParticipation &
    AccountWaitsParticipation &
    HandingSessionParticipation &
    RemindersParticipation,
  options: { logger?: StructuredLogger } = {},
): TurnInterrupts {
  refuseWithoutSources(sources, ["continuedSources"]);
  if (typeof sources.stoppedOutside !== "function") {
    throw new Error("the interrupts need the part of the surface that tells");
  }
  if (typeof sources.accountWaitsStopped !== "function") {
    throw new Error("the interrupts need the part of what waits for accounts");
  }
  if (typeof sources.handingSessionStopped !== "function") {
    throw new Error("the interrupts need the part of the work handed on");
  }
  if (typeof sources.remindersStopped !== "function") {
    throw new Error("the interrupts need the part of the thread's reminders");
  }
  return {
    async interruptAtomic(
      input: InterruptTurnInput,
    ): Promise<InterruptTurnResult> {
      const sessionId = input.sessionId.toLowerCase();
      let completed: ControlResultEvent | undefined;
      const scope: IdempotencyScope = {
        principal: input.principal.ownerId,
        actor: receiptActorOf(input.principal),
        requestId: input.principal.requestId ?? null,
        operation: INTERRUPT,
        resource: sessionId,
        key: input.idempotencyKey,
      };
      const result: InterruptTurnResult = await db.transaction(async (tx) => {
        await lockIdempotencyScope(tx, scope);
        const existing = await findIdempotent(tx, scope);
        const replay = controlReplay(existing, input.payloadHash);
        if (replay) return replay;
        const writer = await lockSessionWriter(tx, {
          principal: input.principal,
          action: "session.control",
          act: "interrupt",
        });

        // The session row lock is what finalize and the execution-gone path
        // take before they give a turn its terminal, so the turn read below
        // cannot change until this commits: either it is already terminal
        // and this is a no-op, or the intent is stored before the terminal
        // and settled by it.
        const [session] = await tx
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.id, sessionId),
              eq(sessions.ownerId, scope.principal),
            ),
          )
          .limit(1)
          .for("update");
        if (!session) return { outcome: "not_found" };
        const refused = await writer.refusal(session);
        if (refused !== null) return { outcome: refused };
        const sequence = parseTurnSequence(input.targetTurnId);
        const [asked] =
          sequence === null
            ? []
            : await tx
                .select({
                  id: turns.id,
                  sequence: turns.sequence,
                  askedSequence: turns.askedSequence,
                  status: turns.status,
                  attemptId: turns.attemptId,
                })
                .from(turns)
                .where(
                  and(
                    eq(turns.sessionId, sessionId),
                    eq(turns.sequence, sequence),
                  ),
                )
                .limit(1);
        if (!asked) return { outcome: "not_found" };
        if (asked.status === "queued") return { outcome: "not_started" };
        // A turn that was cut and goes on by itself is stopped where it is by
        // now: at work in another turn, or about to be.
        const next = OPEN_TURN_STATUSES.includes(asked.status)
          ? null
          : await goingOnFrom(tx, { sessionId, sequence: asked.sequence });
        const waiting = next?.status === "queued" ? next : null;
        const turn = waiting === null && next !== null ? next : asked;
        const open = OPEN_TURN_STATUSES.includes(turn.status);
        // A turn running with no attempt was handed out by the legacy pod
        // lifecycle; nothing there polls for control, so the intent would
        // wait forever.
        if (open && turn.attemptId === null) return { outcome: "unsupported" };
        // The end already stops the turn: its receipt is the answer, and the
        // thread hears of the one stop.
        if (open && session.admissionState === "closed") {
          const ending = await endingReplay(tx, sessionId);
          if (ending) return ending;
        }
        // An ended turn's interrupt closes its parked group, which may resume
        // an answered one onto the workspace GC is removing. Checked before
        // anything is written, so the same request goes through afterwards.
        if (
          !open &&
          session.admissionState === "paused" &&
          session.workspaceReclaimId !== null
        ) {
          return { outcome: "workspace_reclaiming" };
        }

        const at = await dbNow(tx);
        // Of an ended turn, only one still parked for an answer is stopped.
        const [parked] = open
          ? []
          : await tx
              .select({ id: pendingRequests.requestId })
              .from(pendingRequests)
              .where(
                and(
                  eq(pendingRequests.turnId, turn.id),
                  isNotNull(pendingRequests.parkedAt),
                  isNull(pendingRequests.settledAt),
                ),
              )
              .limit(1);
        const leftWork =
          !open &&
          !input.ofRestart &&
          !input.ofMessage &&
          !input.alone &&
          (await backgroundWorkOf(tx, session))?.turn_id ===
            String(turn.sequence);
        const runs = open || leftWork;
        const turnOnly = writer.turnOnly();
        const stop = {
          sessionId,
          kind: INTERRUPT,
          cancelled: 0,
          runningTurnId: String(turn.sequence),
          askedBy: input.principal.actor?.userId ?? null,
        } as const;
        // The stop this is the second half of; it parked in between, maybe.
        const held =
          input.ofRestart === true ||
          input.alone === true ||
          (await stopHolds(tx, stop, input.idempotencyKey));
        const keepParked = turnOnly !== null && !held;
        const takenBack = waiting !== null && !(waiting.answered && keepParked);
        if (takenBack) {
          await cancelGoingOn(tx, { sessionId, turn: waiting, now: at });
        }
        await sources.handingSessionStopped(tx, {
          sessionId,
          askedBy: turnOnly,
          ...((input.ofMessage || input.alone) && {
            asked: turn.askedSequence ?? turn.sequence,
          }),
        });
        if (
          !input.fromThread &&
          (open || takenBack || (parked && !keepParked))
        ) {
          await sources.stoppedOutside(tx, {
            sessionId,
            kind: "interrupted",
            actorUserId: input.principal.actor?.userId ?? null,
            key: `turn:${turn.id}`,
          });
        }
        const receiptId = await interruptTurn(
          tx,
          {
            session,
            turn,
            principal: scope,
            ownerId: scope.principal,
            actor: scope.actor,
            at,
            keepParked,
            leftWork,
          },
          sources,
        );
        // It stays stopped until the word it waits for (session-rest.ts).
        const whole = turnOnly === null && scope.actor !== null;
        const stops = runs || takenBack || (whole && parked !== undefined);
        if (!held && stops && (whole || turnOnly !== null)) {
          await sources.accountWaitsStopped(tx, {
            sessionId,
            askedBy: turnOnly,
          });
          await tx.insert(sessionStops).values({
            ...stop,
            idempotencyKey: `${INTERRUPT}:${receiptId}`,
            // The session goes on; what this turn hung on outside waits for
            // their word (heldWithTurn).
            ...(turnOnly === null
              ? { heldBy: scope.actor }
              : { ownInputOf: turnOnly }),
            createdAt: at,
          });
        }
        if (whole && stops) {
          await settleRest(tx, sessionId);
          if (parked) {
            const { actor, requestId } = scope;
            const by = { at, actor, requestId: requestId ?? null };
            await goesOnWithWaiting(tx, sessionId, by, sources);
          }
        }
        if (stops && !input.alone) {
          await sources.remindersStopped(tx, sessionId);
        }
        const response: ControlAcceptedResponse = {
          receipt_id: receiptId,
          receipt_status: runs ? "accepted" : "succeeded",
        };
        // Its worker waits for input, and no control poll tells an idle one.
        if (leftWork) await notifyAfterCommit(tx, "session_events", sessionId);
        await insertIdempotencyKey(tx, {
          principal: scope.principal,
          operation: scope.operation,
          resource: scope.resource,
          key: scope.key,
          payloadHash: input.payloadHash,
          receiptId,
        });
        if (!runs) {
          completed = {
            acceptedAt: at,
            controlId: receiptId,
            effectiveAt: at,
            operation: "interrupt",
            outcome: turn.status,
            reasonCode: "no_op",
            sessionId,
          };
        }
        return { outcome: "accepted", response };
      });
      if (completed !== undefined) {
        logControlResult(options.logger, completed);
      }
      return result;
    },
  };
}
