import {
  approvalCheckpointFailedEventDataSchema,
  auditIdOf,
  ENDED_ATTEMPT_STATES,
  INVALID_TOOL_NAME,
  mcpServerOf,
  type PendingSettlement,
  postSessionAnswerRequestSchema,
  type RequesterAuth,
  surfaceKindSchema,
} from "@werft-ai/contracts";
import type {
  InvalidateApprovalCheckpointInput,
  InvalidateApprovalCheckpointResult,
  ParkDeclinedInput,
  ParkDeclinedResult,
  PendingControlInput,
  PendingControlResult,
  RegisterPendingInput,
  RegisterPendingResult,
  RequestParkInput,
  RequestParkResult,
  SessionAllowInput,
  SessionAllowResult,
  WorkerFence,
  WorkerPendingStore,
} from "@werft-ai/platform";
import {
  ALLOW_WITHDRAWN,
  mcpConfirmOf,
  publicStatus,
  REQUEST_CANCELLED_BY_TEAM_CHANGE,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  notExists,
  sql,
} from "drizzle-orm";
import { requestPlace, turnPlace } from "../access-control/index.ts";
import { isAssistantRelease } from "../agents/index.ts";
import { runtimeColumns } from "../checkpoints/index.ts";
import { OPEN_TURN_STATUSES, parseTurnSequence } from "../control-shared.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  approvalCheckpoints,
  approvalCheckpointVoids,
  attempts,
  pendingRequests,
  permissionGrants,
  receipts,
  sessionRepositoryAttachments,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import {
  declineBoundaryStop,
  openBoundaryStopFor,
  openBoundaryStopQuery,
} from "./boundary-stop.ts";
import { drainOf, openDrainReceipt } from "./drain.ts";
import { acquireFence, fenceRejection, leaseHeld } from "./fence.ts";
import { noteNoApprover } from "./no-approver-notices.ts";
import { lockDeliveredParked, settleParkedDeliveries } from "./parked-group.ts";
import { openPauseReceipt, openSystemPark } from "./pause-control.ts";
import { awaitingInputAt } from "./pending-status.ts";
import { pendingAttachmentWhere } from "./repository-attachments.ts";
import { sessionAllowCovers } from "./request-places.ts";
import { allowRunsOwnCall, sessionAllowLasts } from "./session-allow-scope.ts";
import {
  announceInputWaitEnded,
  inputWaitBefore,
  recordEvent,
  recordStatus,
  takeInputAgain,
} from "./session-events.ts";
import { noteSessionSignals, type SignalTelling } from "./signal-windows.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";
import {
  parkDueSession,
  personAsked,
  settleDeclinedPark,
  timedParkTerms,
} from "./timed-park.ts";
import { insertAskedToolCallAudit } from "./tool-call-audit.ts";
import { turnCallerRefusal } from "./turn-caller-limit.ts";
import {
  openInterruptFor,
  openInterruptQuery,
  turnInterruptPending,
} from "./turn-interrupts.ts";
import { allowFolder } from "./unspent-grants.ts";

const CANCELLED_BEFORE_ANSWER = {
  park: "the turn was parked before the answer reached the request",
  shutdown: "the worker shut down before the answer reached the request",
  interrupt: "the turn was interrupted before the answer reached the request",
  refused: "the worker refused the answer for this request",
} satisfies Record<NonNullable<PendingSettlement["reason"]>, string>;

// What the worker's word does to the answer's receipt. `answered` means the
// callback got it, whatever it decided, unless the run could not say it held
// the request: then nobody knows whether the engine acted on it. The others
// mean the answer was dropped, so the person who gave it learns it did
// nothing, and why when the worker said.
function receiptEffect(settlement: PendingSettlement) {
  if (settlement.outcome === "answered") {
    return settlement.answer_result === "unknown"
      ? {
          status: "unknown" as const,
          error: {
            code: "REQUEST_STALE",
            message:
              "the engine did not know the request when the answer reached it, so it may or may not have acted on it",
          },
        }
      : { status: "succeeded" as const, error: null };
  }
  if (settlement.outcome === "expired") {
    return {
      status: "failed" as const,
      error: {
        code: "REQUEST_EXPIRED",
        message:
          "the request timed out on the worker before the answer reached it",
      },
    };
  }
  return {
    status: "failed" as const,
    error: {
      code: "REQUEST_STALE",
      message:
        settlement.answer_result === "stale"
          ? "the engine had already closed the request when the answer reached it"
          : settlement.reason !== undefined
            ? CANCELLED_BEFORE_ANSWER[settlement.reason]
            : "the request's callback was gone before the answer reached it",
    },
  };
}

// The event a worker that hands publication over would have published: the
// display copy it registered, which is already redacted, plus the expiry
// only the control plane knows.
function questionEvent(
  requestId: string,
  request: RegisterPendingInput["request"],
  announce: NonNullable<RegisterPendingInput["announce"]>,
  expiresAt: Date,
) {
  return {
    request_id: requestId,
    tool_use_id: announce.tool_use_id,
    kind: request.kind,
    // A permission names its tool in the request, which is what the
    // callback and the pending list act on; the announce cannot restate it.
    tool: request.kind === "permission" ? request.tool : announce.tool,
    input:
      request.kind === "permission"
        ? request.input
        : { questions: request.questions },
    expires_at: expiresAt.toISOString(),
  };
}

/**
 * What the row keeps of the request. The assistant asks its person about each
 * call to a server's tool by itself, whatever its worker offers: every surface
 * then shows all of the input where it takes an allow, and none for longer.
 */
async function keptPayloadOf(
  tx: Database,
  releaseId: string | null,
  request: RegisterPendingInput["request"],
) {
  if (
    request.kind !== "permission" ||
    mcpServerOf(request.tool) === null ||
    releaseId === null ||
    !(await isAssistantRelease(tx, releaseId))
  ) {
    return request;
  }
  const { remember_offer: _, ...kept } = request;
  return { ...kept, read_whole: true };
}

// A parked request's answer is not for the attempt that asked, even one
// still up between the park's finalize and its release: it goes to the turn
// that resumes the park.
export function undelivered(fence: WorkerFence) {
  return and(
    eq(pendingRequests.sessionId, fence.sessionId),
    eq(pendingRequests.attemptId, fence.attemptId),
    isNotNull(pendingRequests.answeredAt),
    isNull(pendingRequests.settledAt),
    isNull(pendingRequests.parkedAt),
  );
}

/**
 * This attempt's open requests a change of managing team cancelled, which it
 * has not settled yet.
 */
function cancelledUnder(fence: WorkerFence) {
  return and(
    eq(pendingRequests.sessionId, fence.sessionId),
    eq(pendingRequests.attemptId, fence.attemptId),
    eq(pendingRequests.settledReason, REQUEST_CANCELLED_BY_TEAM_CHANGE),
    isNull(pendingRequests.settledAt),
    isNull(pendingRequests.parkedAt),
  );
}

// What says whether a poll has anything due, read in one statement without
// a lock.
function dueColumns(db: Database, input: PendingControlInput) {
  const { fence } = input;
  return {
    session: {
      leaseEpoch: sessions.leaseEpoch,
      executionGeneration: sessions.executionGeneration,
      authRevision: sessions.authRevision,
      admissionState: sessions.admissionState,
    },
    attempt: {
      leaseEpoch: attempts.leaseEpoch,
      executionGeneration: attempts.executionGeneration,
      authRevision: attempts.authRevision,
      state: attempts.state,
    },
    leaseHeld: sql<boolean>`${attempts.leaseExpiresAt} > clock_timestamp()`,
    answerDue: sql<boolean>`EXISTS (${db
      .select({ one: sql`1` })
      .from(pendingRequests)
      .where(
        and(
          undelivered(fence),
          gt(pendingRequests.answerSequence, input.answersAfter),
        ),
      )})`,
    cancelDue: sql<boolean>`EXISTS (${db
      .select({ one: sql`1` })
      .from(pendingRequests)
      .where(cancelledUnder(fence))})`,
    interruptOpen: sql<boolean>`EXISTS (${openInterruptQuery(db, fence)})`,
    stopOpen: sql<boolean>`EXISTS (${openBoundaryStopQuery(db, fence)})`,
  };
}

const fenceRowOf = (fence: WorkerFence) =>
  and(eq(sessions.id, fence.sessionId), eq(attempts.id, fence.attemptId));

/** Whether pendingControlAtomic would hand anything over, write or refuse. */
function dueOf(
  row: {
    session: Parameters<typeof fenceRejection>[0]["session"] &
      Pick<typeof sessions.$inferSelect, "admissionState">;
    attempt: Parameters<typeof fenceRejection>[0]["attempt"];
    leaseHeld: boolean;
    answerDue: boolean;
    cancelDue: boolean;
    interruptOpen: boolean;
    stopOpen: boolean;
  },
  fence: WorkerFence,
): boolean {
  if (fenceRejection(row, fence, row.leaseHeld)) return true;
  return (
    // The fence's first acceptance writes: it closes the claim replay.
    row.attempt.state === "allocated" ||
    drainOf(row.session.admissionState) !== undefined ||
    row.answerDue ||
    row.cancelDue ||
    row.interruptOpen ||
    row.stopOpen
  );
}

/**
 * Whether the fence is its attempt's own and live, but the session's epochs
 * moved past it: the STALE_EPOCH every judge of it gives, lock or no lock.
 * An ended attempt is left out because its token no longer authenticates
 * (401, not 409), and a fence that differs from its attempt's epochs because
 * requireScope refuses it by its own rules.
 */
function staleOf(
  row: Parameters<typeof dueOf>[0],
  fence: WorkerFence,
): boolean {
  const { attempt } = row;
  return (
    attempt.leaseEpoch === fence.leaseEpoch &&
    attempt.executionGeneration === fence.executionGeneration &&
    attempt.authRevision === fence.authRevision &&
    !ENDED_ATTEMPT_STATES.includes(attempt.state) &&
    fenceRejection(row, fence, true)?.outcome === "stale_epoch"
  );
}

export function createPostgresWorkerPendingStore(
  db: Database,
  notices: SessionThreadNotices,
  logger?: SignalTelling["logger"],
): WorkerPendingStore {
  return {
    registerAtomic(
      input: RegisterPendingInput,
    ): Promise<RegisterPendingResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const sequence = parseTurnSequence(input.turnId);
        const [turn] = sequence
          ? await tx
              .select({
                id: turns.id,
                status: turns.status,
                sequence: turns.sequence,
                requesterKind: turns.requesterKind,
                requesterAuth: turns.requesterAuth,
              })
              .from(turns)
              .where(
                and(
                  eq(turns.sessionId, fence.sessionId),
                  eq(turns.sequence, sequence),
                  eq(turns.attemptId, fence.attemptId),
                ),
              )
              .limit(1)
          : [];
        if (!turn) return { outcome: "turn_not_found" };

        const [existing] = await tx
          .select()
          .from(pendingRequests)
          .where(eq(pendingRequests.requestId, input.requestId))
          .limit(1)
          .for("update");
        const at = await dbNow(tx);
        if (existing) {
          // A retry of a registration whose response was lost. It stays the
          // same registration — same expiry, answered or not, turn closed or
          // not — until the worker settles it; after that the id is spent.
          // Refusing it once the turn closed would tell the worker no row
          // exists, and it would drop the settlement the row still needs.
          const same =
            existing.sessionId === fence.sessionId &&
            existing.attemptId === fence.attemptId &&
            existing.turnId === turn.id &&
            existing.kind === input.request.kind &&
            existing.inputHash === input.inputHash &&
            existing.toolUseId === (input.announce?.tool_use_id ?? null) &&
            existing.tool === (input.announce?.tool ?? null) &&
            existing.settledAt === null;
          if (!same) return { outcome: "conflict" };
          return {
            outcome: "replayed",
            expiresAt: existing.expiresAt,
            expiresInMs: Math.max(
              0,
              existing.expiresAt.getTime() - at.getTime(),
            ),
          };
        }
        // A new registration only in the turn this attempt is running: a
        // callback belongs to the turn that raised it, and a closed turn has
        // no callback left.
        if (!OPEN_TURN_STATUSES.includes(turn.status)) {
          return { outcome: "turn_not_found" };
        }
        // Accepting the interrupt invalidated the turn's open requests; one
        // registered after it would be a callback nobody can answer.
        if (await turnInterruptPending(tx, turn.id)) {
          return { outcome: "turn_interrupted" };
        }
        if (!leaseHeld(fenced.attempt, at)) return { outcome: "lease_expired" };
        if (input.switchedOff === true) return { outcome: "switched_off" };
        const auth = turn.requesterAuth as RequesterAuth | null;
        if (auth?.method === "person_routine") {
          return { outcome: "no_approver", scheduled: true };
        }
        // A call the auto mode blocked, told to a person or not. Only a
        // registration that is new gets here, so a retry counts none.
        const blocked =
          input.request.kind === "permission" &&
          input.request.classifier?.verdict === "blocked";
        const countBlocked = () =>
          noteSessionSignals(tx, { notices, logger }, fence.sessionId, {
            refused: blocked ? 1 : 0,
          });
        if (input.noApprover !== undefined) {
          const noted = await noteNoApprover(tx, notices, {
            sessionId: fence.sessionId,
            attemptId: fence.attemptId,
            turnRowId: turn.id,
            requestId: input.requestId,
            place: input.noApprover.place,
            now: at,
          });
          if (noted) await countBlocked();
          return { outcome: "no_approver" };
        }
        if (input.confirm !== undefined && !personAsked(turn.requesterKind)) {
          return { outcome: "no_approver" };
        }
        const ttlMs = input.ttlMs();
        const terms = timedParkTerms({
          settings: input.timedPark,
          checkpoint: input.checkpoint !== undefined,
          personAsked: personAsked(turn.requesterKind),
          override: fenced.session.permissionWaitOverride,
          liveTtlMs: ttlMs,
        });
        const expiresAt = new Date(at.getTime() + ttlMs);
        // Read before the insert: whether the stream already says this
        // session is waiting, and whether that is still true. An earlier
        // wait that lapsed with no write is reported first, so the stream
        // does not run one wait into the next.
        const waiting =
          input.announce !== undefined &&
          (await awaitingInputAt(tx, fence.sessionId, at));
        if (
          input.announce !== undefined &&
          fenced.session.inputAnnounced &&
          !waiting
        ) {
          await recordStatus(tx, {
            sessionId: fence.sessionId,
            phase: publicStatus(fenced.session.status, false),
            turnRowId: turn.id,
            now: at,
          });
        }
        const checkpoint = input.checkpoint;
        if (checkpoint !== undefined) {
          const [voided] = await tx
            .select({ at: approvalCheckpointVoids.voidedAt })
            .from(approvalCheckpointVoids)
            .where(
              and(
                eq(approvalCheckpointVoids.manifestRef, checkpoint.manifestRef),
                eq(approvalCheckpointVoids.sessionId, fence.sessionId),
                eq(approvalCheckpointVoids.attemptId, fence.attemptId),
              ),
            );
          await tx.insert(approvalCheckpoints).values({
            manifestRef: checkpoint.manifestRef,
            sessionId: fence.sessionId,
            revision: checkpoint.revision,
            manifestSha256: checkpoint.manifestSha256,
            manifestVersion: checkpoint.manifestVersion ?? null,
            versionsHeld: checkpoint.versionsHeld,
            transcriptBytes: checkpoint.transcriptBytes ?? null,
            ...runtimeColumns(checkpoint.runtime),
            remoteBaseCommit: checkpoint.remoteBaseCommit ?? null,
            attemptId: fence.attemptId,
            turnId: turn.id,
            answersThrough: checkpoint.answersThrough,
            createdAt: at,
            invalidatedAt: voided?.at ?? null,
          });
        }
        await tx.insert(pendingRequests).values({
          requestId: input.requestId,
          sessionId: fence.sessionId,
          turnId: turn.id,
          attemptId: fence.attemptId,
          kind: input.request.kind,
          payload: {
            ...(await keptPayloadOf(
              tx,
              fenced.session.agentReleaseId,
              input.request,
            )),
            ...(input.confirm === undefined ? {} : { confirm: input.confirm }),
          },
          inputHash: input.inputHash,
          expiresAt,
          parkAt:
            terms === null ? null : new Date(at.getTime() + terms.parkAfterMs),
          parkedExpiresAt:
            terms === null ? null : new Date(at.getTime() + terms.parkedTtlMs),
          createdAt: at,
          toolUseId: input.announce?.tool_use_id ?? null,
          tool: input.announce?.tool ?? null,
          checkpointRef: checkpoint?.manifestRef ?? null,
        });
        await countBlocked();
        if (input.request.kind === "permission" && input.announce) {
          const name = auditIdOf(input.announce.tool) ?? INVALID_TOOL_NAME;
          await insertAskedToolCallAudit(tx, {
            session: fenced.session,
            attemptId: fence.attemptId,
            turn: { id: turn.id, sequence: turn.sequence },
            requestId: input.requestId,
            toolUseId: auditIdOf(input.announce.tool_use_id),
            tool: {
              name,
              mcpServer: name === INVALID_TOOL_NAME ? null : mcpServerOf(name),
            },
          });
        }
        if (checkpoint !== undefined) {
          // The engine was still waiting on every row of the turn no answer
          // has reached yet when this was captured, so it covers them too;
          // the checkpoint they were bound to is left for collection.
          await tx
            .update(pendingRequests)
            .set({ checkpointRef: checkpoint.manifestRef })
            .where(
              and(
                eq(pendingRequests.sessionId, fence.sessionId),
                eq(pendingRequests.turnId, turn.id),
                eq(pendingRequests.attemptId, fence.attemptId),
                isNull(pendingRequests.settledAt),
                isNull(pendingRequests.deliveredAt),
                isNull(pendingRequests.parkedAt),
              ),
            );
        }
        if (input.announce !== undefined) {
          // The question first, then the status it opens, in this
          // transaction: a client never sees needs_input for a question it
          // has not been shown. The session row is locked by the fence.
          await recordEvent(tx, {
            sessionId: fence.sessionId,
            type: "question",
            payload: questionEvent(
              input.requestId,
              input.request,
              input.announce,
              expiresAt,
            ),
            turnRowId: turn.id,
            attemptId: fence.attemptId,
            now: at,
          });
          if (!(fenced.session.inputAnnounced && waiting)) {
            await recordStatus(tx, {
              sessionId: fence.sessionId,
              phase: publicStatus(fenced.session.status, true),
              turnRowId: turn.id,
              now: at,
            });
          }
        }
        if (input.checkpointFailure !== undefined) {
          // Written once, with the row: a replay returns above. Unlike the
          // session's pending reason, the next committed checkpoint leaves
          // it in the stream.
          await recordEvent(tx, {
            sessionId: fence.sessionId,
            type: "system",
            payload: approvalCheckpointFailedEventDataSchema.parse({
              type: "system",
              subtype: "approval_checkpoint_failed",
              request_id: input.requestId,
              reason: input.checkpointFailure,
            }),
            turnRowId: turn.id,
            attemptId: fence.attemptId,
            now: at,
          });
        }
        // Due at once: parked here, not at the next reconciler pass, which
        // would hold the slot for up to its interval.
        if (terms?.parkAfterMs === 0) {
          await parkDueSession(tx, fence.sessionId);
        }
        return {
          outcome: "registered",
          expiresAt,
          expiresInMs: ttlMs,
        };
      });
    },

    invalidateApprovalCheckpointAtomic(
      input: InvalidateApprovalCheckpointInput,
    ): Promise<InvalidateApprovalCheckpointResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const at = await dbNow(tx);
        const voided = await tx
          .update(approvalCheckpoints)
          .set({
            invalidatedAt: sql`coalesce(${approvalCheckpoints.invalidatedAt}, ${at})`,
          })
          .where(
            and(
              eq(approvalCheckpoints.manifestRef, input.manifestRef),
              eq(approvalCheckpoints.sessionId, fence.sessionId),
              eq(approvalCheckpoints.attemptId, fence.attemptId),
            ),
          )
          .returning({ ref: approvalCheckpoints.manifestRef });
        if (voided.length === 0) {
          await tx
            .insert(approvalCheckpointVoids)
            .values({
              manifestRef: input.manifestRef,
              sessionId: fence.sessionId,
              attemptId: fence.attemptId,
              voidedAt: at,
            })
            .onConflictDoNothing();
        }
        return { outcome: "ok", invalidated: voided.length === 1 };
      });
    },

    sessionAllowAtomic(input: SessionAllowInput): Promise<SessionAllowResult> {
      const { fence } = input;
      const grant = input.allow === "grant";
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const [row] = await tx
          .select({
            kind: pendingRequests.kind,
            payload: pendingRequests.payload,
            answer: pendingRequests.answer,
            subject: grant
              ? pendingRequests.allowSubject
              : pendingRequests.sessionAllowSubject,
            settledAt: pendingRequests.settledAt,
            settledReason: pendingRequests.settledReason,
            inputHash: pendingRequests.inputHash,
            stands: sql<boolean>`COALESCE(${
              grant
                ? allowRunsOwnCall(tx)
                : sessionAllowLasts(tx, {
                    attemptId: fence.attemptId,
                    inputHash: input.inputHash,
                    olderWorker: input.olderWorker === true,
                  })
            }, false)`,
          })
          .from(pendingRequests)
          .leftJoin(
            permissionGrants,
            eq(permissionGrants.requestId, pendingRequests.requestId),
          )
          .where(
            and(
              eq(pendingRequests.requestId, input.grantRequestId),
              eq(pendingRequests.sessionId, fence.sessionId),
            ),
          )
          .limit(1);
        const answer = postSessionAnswerRequestSchema.safeParse(row?.answer);
        const asked = await turnPlace(
          tx,
          async () => [],
          fence.sessionId,
          fence.attemptId,
          input.turnId,
        );
        // Only a turn this attempt still runs, with no interrupt waiting on
        // it, may make a call at all.
        const sequence = parseTurnSequence(input.turnId);
        const [asking] =
          sequence === null
            ? []
            : await tx
                .select({
                  id: turns.id,
                  status: turns.status,
                  attemptId: turns.attemptId,
                })
                .from(turns)
                .where(
                  and(
                    eq(turns.sessionId, fence.sessionId),
                    eq(turns.sequence, sequence),
                  ),
                )
                .limit(1);
        const running =
          asking !== undefined &&
          asking.attemptId === fence.attemptId &&
          OPEN_TURN_STATUSES.includes(asking.status) &&
          !(await turnInterruptPending(tx, asking.id));
        const allows =
          running &&
          row !== undefined &&
          row.kind === "permission" &&
          row.subject !== null &&
          answer.success &&
          answer.data.kind === "permission" &&
          answer.data.decision === "allow" &&
          row.stands &&
          (grant
            ? // Left for this very turn, handed to this attempt and not spent,
              // for the very call it was asked for.
              row.settledAt === null &&
              row.settledReason !== ALLOW_WITHDRAWN &&
              row.inputHash === input.inputHash &&
              madeWhereAllowed(row, input.folder) &&
              (await grantUnspent(
                tx,
                fence,
                input.grantRequestId,
                input.turnId,
              ))
            : answer.data.remember === "session") &&
          sessionAllowCovers(
            await requestPlace(
              tx,
              async () => [],
              fenced.session.ownerId,
              fence.sessionId,
              input.grantRequestId,
            ),
            asked,
          );
        if (!allows) return { outcome: "ok", grant: null };
        const limited = await turnCallerRefusal(
          tx,
          fence.sessionId,
          input.turnId,
          asked?.requesterUserId ?? null,
        );
        // As in pendingControlAtomic: an allow handed over after the lease
        // ended would let the engine act for an owner that is gone.
        if (!leaseHeld(fenced.attempt, await dbNow(tx))) {
          return { outcome: "lease_expired" };
        }
        return {
          outcome: "ok",
          grant: { ownerScope: fenced.session.ownerId, subject: row.subject },
          ...(limited === null ? {} : { callerLimited: limited }),
        };
      });
    },

    withdrawAllowAtomic({ fence, requestId }) {
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        await tx
          .update(pendingRequests)
          .set({ settledReason: ALLOW_WITHDRAWN })
          .where(
            and(
              eq(pendingRequests.requestId, requestId),
              eq(pendingRequests.sessionId, fence.sessionId),
              isNull(pendingRequests.settledAt),
              isNull(pendingRequests.settledReason),
              sql`${pendingRequests.answer} ->> 'decision' = 'allow'`,
              sql`${pendingRequests.payload} ->> 'classifier' IS NOT NULL`,
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(permissionGrants)
                  .where(
                    and(
                      eq(permissionGrants.requestId, pendingRequests.requestId),
                      isNotNull(permissionGrants.consumedAt),
                    ),
                  ),
              ),
            ),
          );
        return { outcome: "ok" as const };
      });
    },

    pendingControlAtomic(
      input: PendingControlInput,
    ): Promise<PendingControlResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const locked =
          input.settled.length === 0
            ? []
            : await tx
                .select()
                .from(pendingRequests)
                .where(
                  and(
                    eq(pendingRequests.sessionId, fence.sessionId),
                    eq(pendingRequests.attemptId, fence.attemptId),
                    inArray(
                      pendingRequests.requestId,
                      input.settled.map((item) => item.request_id),
                    ),
                    // The answer, the expiry or a close settles a parked one.
                    isNull(pendingRequests.parkedAt),
                  ),
                )
                .orderBy(asc(pendingRequests.requestId))
                .for("update");
        const delivered = input.delivered ?? [];
        const parked =
          delivered.length === 0
            ? []
            : await lockDeliveredParked(tx, {
                fence,
                requestIds: delivered.map((item) => item.request_id),
              });
        const due = await tx
          .select({
            requestId: pendingRequests.requestId,
            sequence: pendingRequests.answerSequence,
            answer: pendingRequests.answer,
            inputHash: pendingRequests.inputHash,
            answerSurface: pendingRequests.answerSurface,
            allowSubject: pendingRequests.allowSubject,
            refusedCall: sql<boolean>`${pendingRequests.payload} ->> 'classifier' IS NOT NULL`,
            confirm: sql<unknown>`${pendingRequests.payload} -> 'confirm'`,
            settledReason: pendingRequests.settledReason,
            stands: sql<boolean>`COALESCE(${allowRunsOwnCall(tx)}, false)`,
          })
          .from(pendingRequests)
          .where(
            and(
              undelivered(fence),
              gt(pendingRequests.answerSequence, input.answersAfter),
            ),
          )
          .orderBy(asc(pendingRequests.answerSequence));
        const cancelled = await tx
          .select({ requestId: pendingRequests.requestId })
          .from(pendingRequests)
          .where(cancelledUnder(fence))
          .orderBy(asc(pendingRequests.requestId));
        const control = await openInterruptFor(tx, {
          sessionId: fence.sessionId,
          attemptId: fence.attemptId,
        });
        // The session row was locked with the fence, so this is the pause
        // as the attempt's lease sees it.
        // A close drains through the same control as a pause.
        const [pause] =
          drainOf(fenced.session.admissionState) !== undefined
            ? await tx
                .select({ id: receipts.id, createdAt: receipts.createdAt })
                .from(receipts)
                .where(openDrainReceipt(fence.sessionId))
                .limit(1)
            : [];
        const stop = await openBoundaryStopFor(tx, fence);
        // Judged after every read that can wait on a lock and before the
        // first write: returning lease_expired does not roll back, and an
        // answer handed over after the lease ended would let the engine act
        // for an owner that is gone.
        const at = await dbNow(tx);
        if (!leaseHeld(fenced.attempt, at)) {
          return { outcome: "lease_expired" };
        }
        const byId = new Map(locked.map((row) => [row.requestId, row]));
        const waitingBefore =
          locked.length > 0 && (await inputWaitBefore(tx, fenced.session, at));
        const settledNow = new Set<string>();
        const settledTurns = new Set<number>();
        for (const settlement of input.settled) {
          const row = byId.get(settlement.request_id);
          // Unknown or already settled: the first word stands, and a
          // repeat of it is what a retried poll looks like.
          if (!row || row.settledAt !== null) continue;
          // Nothing was delivered, so there is nothing to have answered.
          if (settlement.outcome === "answered" && row.answeredAt === null) {
            continue;
          }
          await tx
            .update(pendingRequests)
            .set({
              settledAt: at,
              settledOutcome: settlement.outcome,
              // An allow withdrawn before stays so, whatever its denial met.
              settledReason: row.settledReason ?? settlement.reason ?? null,
              settledAnswerResult: settlement.answer_result ?? null,
              resolvedAt: row.resolvedAt ?? at,
            })
            .where(eq(pendingRequests.requestId, row.requestId));
          row.settledAt = at;
          settledNow.add(row.requestId);
          settledTurns.add(row.turnId);
          if (row.answerReceiptId !== null) {
            const effect = receiptEffect(settlement);
            await tx
              .update(receipts)
              .set({ ...effect, updatedAt: at })
              .where(
                and(
                  eq(receipts.id, row.answerReceiptId),
                  eq(receipts.status, "accepted"),
                ),
              );
          }
        }
        // Their cards say an answer that nothing acted on.
        await notices.redrawParkedCards(tx, {
          sessionId: fence.sessionId,
          requestIds: input.settled.flatMap((settlement) =>
            settlement.outcome === "cancelled" &&
            settledNow.has(settlement.request_id) &&
            byId.get(settlement.request_id)?.answeredAt
              ? [settlement.request_id]
              : [],
          ),
        });
        if (settledNow.size > 0) {
          await announceInputWaitEnded(tx, {
            sessionId: fence.sessionId,
            waitingBefore,
            // The turn whose requests this call closed; a retried batch
            // can also carry rows an earlier call already settled.
            turnRowId:
              settledTurns.size === 1 ? ([...settledTurns][0] ?? null) : null,
            at,
          });
        }
        await settleParkedDeliveries(tx, { rows: parked, delivered, at });
        // A worker that cannot read the ask, or says it will not stop the
        // turn there, has declined it: the turn runs on, never asked again.
        const stopDeclined =
          stop !== null &&
          (input.boundaryStop === undefined ||
            input.boundaryStop.declined === String(stop.turnSequence));
        if (stop !== null && stopDeclined) {
          await declineBoundaryStop(tx, stop.turnRowId);
        }
        const rows = due.filter((row) => !settledNow.has(row.requestId));
        if (rows.length > 0) {
          // Handed over from here: past this commit an engine may act on
          // the answer.
          await tx
            .update(pendingRequests)
            .set({ deliveredAt: at })
            .where(
              and(
                inArray(
                  pendingRequests.requestId,
                  rows.map((row) => row.requestId),
                ),
                isNull(pendingRequests.deliveredAt),
              ),
            );
        }
        return {
          outcome: "ok",
          cancelled: cancelled.flatMap(({ requestId }) =>
            settledNow.has(requestId) ? [] : [requestId],
          ),
          control:
            control !== null
              ? {
                  controlId: control.controlId,
                  kind: "interrupt",
                  turnId: String(control.turnSequence),
                  issuedAt: control.issuedAt,
                }
              : pause === undefined
                ? stop === null || stopDeclined
                  ? null
                  : {
                      controlId: `boundary_stop:${stop.turnSequence}`,
                      kind: "boundary_stop",
                      turnId: String(stop.turnSequence),
                      issuedAt: stop.requestedAt,
                      reason: stop.reason,
                    }
                : {
                    controlId: pause.id,
                    // pause_reason holds only while pausing or paused, so
                    // a close's drain is never a park.
                    kind:
                      fenced.session.pauseReason === "awaiting_input"
                        ? "park"
                        : "pause",
                    turnId: null,
                    issuedAt: pause.createdAt,
                  },
          answers: rows.map((row) => ({
            sequence: row.sequence as number,
            answer: postSessionAnswerRequestSchema.parse(row.answer),
            inputHash: row.inputHash,
            answerSurface:
              surfaceKindSchema.safeParse(row.answerSurface).data ?? null,
            allow: {
              ownerScope: fenced.session.ownerId,
              subject: row.allowSubject,
              refusedCall: row.refusedCall,
              withdrawn: row.settledReason === ALLOW_WITHDRAWN,
              ended: !row.stands,
              confirm: mcpConfirmOf({ confirm: row.confirm ?? undefined }),
            },
          })),
        };
      });
    },

    async pendingControlDue(input: PendingControlInput): Promise<boolean> {
      // One statement, no lock, as nextInputPending reads its fence. It
      // never answers the worker itself: whatever pendingControlAtomic would
      // hand over, write or refuse sends the poll there, so a refused fence
      // gets the refusal it always got, and a lease whose renewal is still
      // to commit is judged after it under the lock.
      const [row] = await db
        .select(dueColumns(db, input))
        .from(sessions)
        .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
        .where(fenceRowOf(input.fence))
        .limit(1);
      return row === undefined || dueOf(row, input.fence);
    },

    async pendingControlQuiet(input) {
      const { fence } = input;
      // The token is the one authenticate would resolve only for this
      // attempt; its epochs and state are the attempt row's, which the
      // fence judges as requireScope would.
      const [row] = await db
        .select({
          ...dueColumns(db, input),
          sessionId: sessions.id,
          tokenHeld: sql<boolean>`EXISTS (${db
            .select({ one: sql`1` })
            .from(workerCredentials)
            .where(
              and(
                eq(workerCredentials.attemptId, attempts.id),
                eq(workerCredentials.tokenHash, input.tokenHash),
                eq(workerCredentials.purpose, "gateway"),
                isNull(workerCredentials.revokedAt),
                gt(workerCredentials.expiresAt, DB_NOW),
              ),
            )})`,
          attachmentPending: sql<boolean>`EXISTS (${db
            .select({ one: sql`1` })
            .from(sessionRepositoryAttachments)
            .where(pendingAttachmentWhere(fence.sessionId))})`,
        })
        .from(sessions)
        .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
        .where(fenceRowOf(fence))
        .limit(1);
      if (
        row?.tokenHeld !== true ||
        // As sent, the way requireScope compares a principal with a body.
        row.sessionId !== fence.sessionId
      ) {
        return "ask";
      }
      if (staleOf(row, fence)) return "stale";
      return !row.attachmentPending && !dueOf(row, fence) ? "empty" : "ask";
    },

    /**
     * The worker will not park: the session goes back to active and the turn
     * runs on, its requests still waiting. Only while the park is still the
     * open pause — a person's pause that took it over, or one already
     * superseded, stands.
     */
    parkDeclinedAtomic(input: ParkDeclinedInput): Promise<ParkDeclinedResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const { session } = fenced;
        if (
          session.admissionState !== "pausing" ||
          session.pauseReason !== "awaiting_input"
        ) {
          return { outcome: "ok", reverted: false };
        }
        const [pause] = await tx
          .select({ id: receipts.id })
          .from(receipts)
          .where(openPauseReceipt(fence.sessionId))
          .limit(1)
          .for("update");
        if (pause?.id !== input.pauseControlId) {
          return { outcome: "ok", reverted: false };
        }
        // After the receipt lock's wait, before the first write.
        const now = await dbNow(tx);
        if (!leaseHeld(fenced.attempt, now)) {
          return { outcome: "lease_expired" };
        }
        // The worker keeps its epoch and lease, as when a resume cancels a
        // pause still draining; pause_reason clears with the admission.
        const status = await takeInputAgain(tx, fence.sessionId, {
          revision: sql`${sessions.revision} + 1`,
          updatedAt: now,
        });
        await tx
          .update(receipts)
          .set({
            status: "failed",
            error: {
              code: "PAUSE_CANCELLED",
              message: `the worker declined the park (${input.reason})`,
            },
            updatedAt: now,
          })
          .where(eq(receipts.id, pause.id));
        await settleDeclinedPark(tx, {
          sessionId: fence.sessionId,
          attemptId: fence.attemptId,
          reason: input.reason,
          now,
        });
        await recordStatus(tx, {
          sessionId: fence.sessionId,
          phase: publicStatus(
            status,
            await awaitingInputAt(tx, fence.sessionId, now),
          ),
          extra: {
            admission_state: "active",
            park_declined: { pause_control_id: pause.id, reason: input.reason },
          },
          turnRowId: null,
          now,
        });
        return { outcome: "ok", reverted: true };
      });
    },

    /**
     * The worker's own turn is about to run past its deadline waiting on
     * nobody but a person: the same system pause a timed park opens, named
     * so the worker can cut, finalize and release under it. Asked again
     * while that park is still the open pause, it names the same one.
     */
    requestParkAtomic(input: RequestParkInput): Promise<RequestParkResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const { session } = fenced;
        const sequence = parseTurnSequence(input.turnId);
        const [turn] =
          sequence === null
            ? []
            : await tx
                .select({ id: turns.id })
                .from(turns)
                .where(
                  and(
                    eq(turns.sessionId, fence.sessionId),
                    eq(turns.sequence, sequence),
                    eq(turns.attemptId, fence.attemptId),
                    inArray(turns.status, OPEN_TURN_STATUSES),
                  ),
                )
                .limit(1);
        if (!turn) return { outcome: "not_found" };
        const [pause] =
          session.admissionState === "pausing" &&
          session.pauseReason === "awaiting_input"
            ? await tx
                .select({ id: receipts.id })
                .from(receipts)
                .where(openPauseReceipt(fence.sessionId))
                .limit(1)
            : [];
        const open = await tx
          .select({ answeredAt: pendingRequests.answeredAt })
          .from(pendingRequests)
          .where(
            and(
              eq(pendingRequests.turnId, turn.id),
              eq(pendingRequests.attemptId, fence.attemptId),
              isNull(pendingRequests.settledAt),
              isNull(pendingRequests.parkedAt),
            ),
          );
        const now = await dbNow(tx);
        if (!leaseHeld(fenced.attempt, now)) {
          return { outcome: "lease_expired" };
        }
        if (pause !== undefined) {
          return { outcome: "ok", pauseControlId: pause.id };
        }
        if (session.admissionState !== "active") {
          return {
            outcome: "refused",
            reason: `the session is ${session.admissionState}`,
          };
        }
        if (open.length === 0) {
          return { outcome: "refused", reason: "the turn waits on no request" };
        }
        // An answer already on its way would be cut off by the park.
        if (open.some((row) => row.answeredAt !== null)) {
          return {
            outcome: "refused",
            reason: "an answer has not been settled yet",
          };
        }
        return {
          outcome: "ok",
          pauseControlId: await openSystemPark(tx, session, now),
        };
      });
    },
  };
}

// Whether the call is made in the folder its allow is for. An allow that names
// none passes here: a worker that compares folders never spends one.
function madeWhereAllowed(
  row: { payload: unknown; answer: unknown },
  folder: string | null | undefined,
): boolean {
  const allowed = allowFolder(row.payload, row.answer);
  return allowed === undefined || (allowed !== null && allowed === folder);
}

// The grant a parked allow left for turn `turnId`, carried by this attempt's
// claim and not spent yet.
async function grantUnspent(
  tx: Database,
  fence: WorkerFence,
  requestId: string,
  turnId: string,
): Promise<boolean> {
  const sequence = parseTurnSequence(turnId);
  if (sequence === null) return false;
  const [row] = await tx
    .select({ requestId: permissionGrants.requestId })
    .from(permissionGrants)
    .innerJoin(turns, eq(turns.id, permissionGrants.turnId))
    .where(
      and(
        eq(permissionGrants.requestId, requestId),
        eq(permissionGrants.sessionId, fence.sessionId),
        eq(permissionGrants.attemptId, fence.attemptId),
        isNull(permissionGrants.consumedAt),
        eq(turns.sequence, sequence),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .limit(1);
  return row !== undefined;
}
