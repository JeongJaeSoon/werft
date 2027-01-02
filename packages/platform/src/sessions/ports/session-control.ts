import type {
  AdmissionState,
  ControlAcceptedResponse,
  RecoveryDecisionRequest,
  RecoveryDecisionResponse,
  ResumeSessionResponse,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type {
  AgentDeletedRefusal,
  EmergencyStoppedRefusal,
  InputLimits,
} from "./session-unit-of-work.ts";

export type EndedAdmissionState = Extract<
  AdmissionState,
  "stopping" | "stopped" | "closing" | "closed"
>;

export type TerminateSessionInput = {
  principal: Principal;
  sessionId: string;
  idempotencyKey: string;
  payloadHash: string;
  expectedRevision: number;
  // When given, a session in another admission is a revision conflict.
  expectedAdmissionState?: AdmissionState;
  reason: string | null;
  // An owner's stop, with their reason: the session is not resumed or
  // started fresh again.
  adminReason?: string;
  now: Date;
};

/**
 * The caller, judged again under the write's locks: `not_found` when they no
 * longer see the session, `view_only` when they may only view it now
 * (`shareAccess`), `actor_inactive` when they may no longer do this.
 */
type CallerRefused = {
  outcome: "not_found" | "actor_inactive" | "view_only";
};

export type TerminateSessionResult =
  | { outcome: "accepted" | "replayed"; response: ControlAcceptedResponse }
  | { outcome: "conflict" }
  | CallerRefused
  // expected_revision does not match the row: the caller decided on a
  // state it no longer sees.
  | { outcome: "revision_conflict"; currentRevision: number }
  // expected_admission_state does not match the row, whatever the revision.
  | {
      outcome: "admission_conflict";
      admissionState: AdmissionState;
      currentRevision: number;
    }
  // A closed session has nothing left to terminate, nor does the owner's end
  // on a frozen one that has ended.
  | { outcome: "rejected"; admissionState: EndedAdmissionState }
  // Bound through the legacy pod lifecycle, which has no kill path; the
  // command is refused rather than accepted on a promise nothing can keep.
  | { outcome: "unsupported" };

export type RecoveryDecisionInput = {
  principal: Principal;
  sessionId: string;
  idempotencyKey: string;
  payloadHash: string;
  decision: RecoveryDecisionRequest;
  now: Date;
  // Decided as one who may write to the session, not as its operator.
  asWriter?: boolean;
  // An operator's, with a reason, which the session's share does not limit.
  justified?: boolean;
};

export type RecoveryDecisionResult =
  | { outcome: "accepted" | "replayed"; response: RecoveryDecisionResponse }
  | { outcome: "conflict" }
  | CallerRefused
  | { outcome: "revision_conflict"; currentRevision: number }
  // A closed session takes no further decision.
  | { outcome: "rejected"; admissionState: Extract<AdmissionState, "closed"> }
  // abandon/confirm_completed while the previous execution is not yet
  // confirmed gone: the decision would race the exit observation.
  | { outcome: "execution_unconfirmed" }
  // The target turn is not one awaiting a decision; null when the session
  // has no such turn at all.
  | { outcome: "turn_not_unknown"; turnStatus: string | null }
  // Legacy pod binding: no execution to confirm gone, no kill path.
  | { outcome: "unsupported" }
  // confirm_completed with no trusted committed checkpoint that reaches the target
  // turn: the session could only resume from a state that lacks the work
  // being confirmed, so the decision is refused (abandon or close instead).
  | { outcome: "checkpoint_not_covering" }
  // close through recovery-decisions on a session with nothing to recover: it
  // is the operator's answer to an unknown outcome, a pending kill or a session
  // left without a restorable checkpoint, not an ordinary close.
  | { outcome: "not_in_recovery"; admissionState: AdmissionState }
  // start_fresh or retry_restore over a turn whose outcome is still
  // unknown: abandon or confirm_completed settles it first.
  | { outcome: "unknown_turn_left"; turnId: string }
  // start_fresh or retry_restore on a session whose workspace GC has
  // claimed and not yet settled, as for resume.
  | { outcome: "workspace_reclaiming" }
  // start_fresh on a session that cannot go live under an authoritative
  // spec pin, as for resume.
  | { outcome: "pin_required" }
  // start_fresh or retry_restore on a session whose execution authority an
  // operator revoked; only the operator's restore lifts it.
  | { outcome: "execution_revoked" }
  // start_fresh or retry_restore on a session stopped for a deleted source:
  // a close is the only decision left.
  | { outcome: "source_deleted" }
  // start_fresh or retry_restore on a session whose Slack channel, agent or
  // workspace is emergency-stopped, or its agent deleted, as for resume.
  | EmergencyStoppedRefusal
  | AgentDeletedRefusal
  // start_fresh on a session an owner stopped, as for resume.
  | { outcome: "terminated" }
  // retry_restore on a session its failed restores did not stop: restoring
  // the same checkpoint again answers nothing else.
  | { outcome: "not_restore_failed"; admissionState: AdmissionState };

export type PauseSessionInput = TerminateSessionInput;

export type PauseSessionResult =
  | { outcome: "accepted" | "replayed"; response: ControlAcceptedResponse }
  | { outcome: "conflict" }
  | CallerRefused
  | { outcome: "revision_conflict"; currentRevision: number }
  // Only an active session pauses; every other state keeps its own answer.
  | { outcome: "rejected"; admissionState: Exclude<AdmissionState, "active"> }
  // Nothing is running, so nothing will ever checkpoint, and the committed
  // one does not reach the last turn that ran (or a blocker leaves it
  // untrusted): pausing now would promise a restore point that is not there.
  | { outcome: "checkpoint_unavailable" }
  // Legacy pod binding, as for terminate.
  | { outcome: "unsupported" };

export type CloseSessionInput = TerminateSessionInput;

export type CloseSessionResult =
  | { outcome: "accepted" | "replayed"; response: ControlAcceptedResponse }
  | { outcome: "conflict" }
  | CallerRefused
  | { outcome: "revision_conflict"; currentRevision: number }
  // active, paused and a resumable stopped close; every other state keeps
  // its own answer.
  | {
      outcome: "rejected";
      admissionState: Exclude<
        AdmissionState,
        "active" | "paused" | "stopped" | "recovery_required"
      >;
    }
  // recovery_required, or a stopped session that cannot be resumed: a
  // recovery close is the way to end it.
  | { outcome: "recovery_required" }
  // Nothing is left to drain and no trusted checkpoint covers the last turn
  // that ran, so the close would end the session on work it cannot show.
  | { outcome: "checkpoint_unavailable" }
  // Legacy pod binding, as for terminate.
  | { outcome: "unsupported" };

export type ResumeSessionInput = {
  principal: Principal;
  sessionId: string;
  idempotencyKey: string;
  payloadHash: string;
  /**
   * `heavy_token_use`: lifts that pause alone, for whoever may write to the
   * session, as a message of theirs does, whatever its revision is. A session
   * it no longer holds answers `went_on`.
   */
  expectedRevision: number | "heavy_token_use";
  now: Date;
  /**
   * Asked only of a session paused for heavy token use, which stays paused
   * past its limits; throws while the limits cannot be read. Left out, such
   * a session is held as past them.
   */
  limits?: () => InputLimits;
};

export type ResumeSessionResult =
  | { outcome: "accepted" | "replayed"; response: ResumeSessionResponse }
  | { outcome: "went_on" }
  | { outcome: "conflict" }
  | CallerRefused
  | { outcome: "revision_conflict"; currentRevision: number }
  // Nothing to resume from: closed, still active, or already resuming.
  | {
      outcome: "rejected";
      admissionState: Exclude<
        AdmissionState,
        "stopped" | "stopping" | "recovery_required" | "paused" | "pausing"
      >;
    }
  // A pause whose stop intent is written (or whose drainer is gone) can no
  // longer be cancelled; it settles `paused` and is resumed from there.
  | { outcome: "pause_committing" }
  // An unknown turn or an unconfirmed exit still needs an operator.
  | { outcome: "recovery_required"; unconfirmedTurnId: string | null }
  // No committed checkpoint to restore; the client closes or starts anew.
  // No committed checkpoint, or one a durable checkpoint blocker leaves
  // untrusted (checkpoint_pending_reason).
  | { outcome: "checkpoint_unavailable" }
  // Legacy pod binding, as for terminate.
  | { outcome: "unsupported" }
  // GC has claimed the stopped session's workspace and not yet settled the
  // removal; the same request succeeds once it has.
  | { outcome: "workspace_reclaiming" }
  // Its Slack channel, agent or workspace is emergency-stopped until that is
  // turned on again.
  | EmergencyStoppedRefusal
  | AgentDeletedRefusal
  // Paused for heavy token use with its spend past the session's limits:
  // it stays paused until an owner raises them.
  | { outcome: "budget_exceeded" }
  // No owner has given the session's agent a budget.
  | { outcome: "agent_budget_zero" }
  // The spec pin is authoritative and the session has no release or no pin
  // on its own model, so it cannot go live again; retrying changes nothing.
  | { outcome: "pin_required" }
  // An operator revoked the session's execution authority.
  | { outcome: "execution_revoked" }
  // A source of one of the session's turns was deleted; only a close is left.
  | { outcome: "source_deleted" }
  // The session is frozen: its requester left and nobody took it over.
  | { outcome: "awaiting_takeover" }
  // An owner stopped the session; its requester goes on in a new one.
  | { outcome: "terminated" }
  // The parked turn still waits on requests nobody answered and that have
  // not expired.
  | { outcome: "pending_requests_open"; waitingFor: number }
  // A preview session's requester no longer manages its agent.
  | { outcome: "preview_refused" };

export type RenameSessionInput = {
  principal: Principal;
  sessionId: string;
  // Already normalised (normalizeSessionTitle).
  title: string;
  now: Date;
};

export type RenameSessionResult =
  | CallerRefused
  | { outcome: "renamed"; changed: boolean };

/**
 * The terminate transaction blocks dispatch, discards the epoch, cancels queued
 * input, invalidates pending requests and records the generation-specific kill
 * intent. The kill itself happens outside, and the receipt only succeeds once
 * the execution is seen gone.
 */
export interface SessionControl {
  terminateAtomic(
    input: TerminateSessionInput,
  ): Promise<TerminateSessionResult>;
  /**
   * Admission goes pausing and the bound worker is asked to drain. Queued input
   * and open questions stay. The receipt succeeds only once the execution is
   * seen gone with a committed checkpoint covering every turn that ran.
   */
  pauseAtomic(input: PauseSessionInput): Promise<PauseSessionResult>;
  /**
   * The owner's ordinary close. A bound worker drains as for a pause and the
   * session goes `closing`; it is `closed` once the execution is seen gone
   * with a checkpoint covering every turn that ran. A session with nothing
   * left to drain is closed in this transaction. Queued input is cancelled
   * in the transaction that closes the session.
   */
  closeAtomic(input: CloseSessionInput): Promise<CloseSessionResult>;
  /**
   * A recovery decision, decided under the session lock, with the receipt and
   * audit event in the same transaction.
   */
  decideRecoveryAtomic(
    input: RecoveryDecisionInput,
  ): Promise<RecoveryDecisionResult>;
  /**
   * Resume from `stopped`: the session admits input again and, if input is
   * queued, is signalled for a new worker that restores the committed
   * checkpoint. Input cancelled by terminate stays cancelled.
   *
   * From `paused`: the session goes `resuming` and the receipt
   * stays accepted until the new worker reports it restored the checkpoint
   * (WorkerUnitOfWork.readyAtomic). From `pausing`, while the drainer still
   * holds the session and no stop intent is written, the pause is cancelled
   * instead and the session is active again with the same worker.
   */
  resumeAtomic(input: ResumeSessionInput): Promise<ResumeSessionResult>;
  /**
   * Sets the title in any admission state and, when it changed, writes a
   * `status` event carrying it. Neither the revision nor a receipt moves:
   * a name is no control.
   */
  renameAtomic(input: RenameSessionInput): Promise<RenameSessionResult>;
}
