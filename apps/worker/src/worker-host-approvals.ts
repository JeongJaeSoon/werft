import {
  allowCoversFolder,
  type BootstrapClaimResponse,
  type CheckpointRef,
  CONFIRMED_WEB_READ_REQUEST_TOOL,
  type PermissionGrant,
  type WorkerScope,
  writesToAgent,
} from "@werft-ai/contracts";
import {
  type AdmissionHold,
  type AgentInput,
  type AgentRun,
  type AnswerResult,
  type ApprovalDecisionPayload,
  type ApprovalRequested,
  type CarriedAnswers,
  rulesCover,
} from "@werft-ai/runtime-core";
import {
  atToolBoundary,
  type BoundaryGateHost,
  boundaryGateOf,
  DRAIN_STOP_REASON,
} from "./boundary-stop.ts";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerLogger } from "./console-logger.ts";
import { messageOf as describe } from "./message-of.ts";
import { PARKED_STATE_MAX_BYTES, parkReadinessOf } from "./park-readiness.ts";
import type {
  ApprovalCheckpointer,
  PendingRequestRegistry,
  SessionAllow,
} from "./pending-requests.ts";
import { permissionPolicyDigest } from "./permission-policy.ts";
import { LIMIT_CUTS } from "./turn-limits.ts";
import {
  type AllowVerdict,
  APPROVAL_CHECKPOINT_MS,
  ASK,
  cuttable,
  SESSION_ALLOW_UNDECIDED_BACKOFF_MS,
  SESSION_ALLOW_UNDECIDED_HOLD_MS,
  SESSION_ALLOWS_HELD,
  type Stop,
  type Turn,
  undecidedAllow,
  type WorkerHostOptions,
  within,
} from "./worker-host-types.ts";
import { stopUncovered } from "./yield-preflight.ts";

const REFUSAL_STANDS =
  "Auto mode refused this call before, and no allow for it is left to use, so it was not run. This is not a user decision.";

/** What the approval path reads of the host, and the host steps it calls. */
export type TurnApprovalsDeps = {
  readonly abandonment: AbortController;
  readonly checkpoints: WorkerCheckpointPort;
  readonly logger: WorkerLogger;
  readonly mirrorError: string | undefined;
  readonly options: WorkerHostOptions;
  readonly ownerLost: boolean;
  readonly pending: PendingRequestRegistry | undefined;
  readonly scope: WorkerScope;
  readonly stopping: Stop | undefined;
  readonly turn: Turn | undefined;
  armInterruptGrace(turn: Turn): void;
  sendInterrupt(run: AgentRun, turn: Turn): void;
  sleep(ms: number): Promise<void>;
};

/**
 * The approvals of the turn in flight: grants the claim carried, allows held
 * for the session, approval-wait checkpoints and the admission hold that voids
 * them.
 */
export class TurnApprovals {
  /**
   * Approval-wait checkpoints of the current turn that may be committed and
   * are not yet void, and the admission hold that voids them before any
   * tool starts.
   */
  private approvalCheckpoints: string[] = [];
  private admissionHold: AdmissionHold | undefined;
  /** The claim's: allows the turn this attempt resumes may spend once each. */
  private grants: PermissionGrant[] = [];
  /** The claim's permission policy, as a grant must name it to be spent. */
  private policyDigest: string | undefined;
  /**
   * The server parks a turn that waits on a person for a call auto mode
   * refused (`runtime_config.classifier_park`), and hands the allow to the
   * turn that carries it on.
   */
  private parksRefused = false;
  /** The server takes the rules a session allow covered a call by. */
  private reportsRules = false;
  // Grants taken for a call whose /allow-check has not answered: the turn's
  // end reports them unused if the answer never comes back to spend them.
  private grantsInCheck = new Set<PermissionGrant>();
  /**
   * Allows for the session, newest last. The engine never holds them: each
   * call one covers is put to the gateway first, which judges the person who
   * gave it as they stand now. Memory only, so a new attempt asks again.
   */
  private sessionAllows: SessionAllow[] = [];
  /** Calls held while their session allow is checked, by local id. */
  readonly checking = new Map<string, { withdrawn: boolean }>();

  constructor(private readonly deps: TurnApprovalsDeps) {}

  /** Takes what a new claim says of approvals, in place of the last one's. */
  claimed({
    grants,
    runtime_config: config,
  }: Pick<BootstrapClaimResponse, "grants" | "runtime_config">): void {
    this.grants = [...(grants ?? [])];
    this.parksRefused = config.classifier_park === true;
    this.reportsRules = config.session_allow_rules === true;
    // Only a server that sent `classifier_approval` parses the digest a
    // registration carries and hands it back on grants.
    this.policyDigest =
      config.classifier_approval === true
        ? permissionPolicyDigest(config)
        : undefined;
  }

  onApprovalRequested(run: AgentRun, request: ApprovalRequested): void {
    const answer = async (
      decision: ApprovalDecisionPayload,
    ): Promise<AnswerResult> => {
      const result = await run.answer({
        ...decision,
        localId: request.localId,
        inputHash: request.inputHash,
      });
      if (result === "unknown") {
        this.deps.logger.warn("worker.approval.answer_unknown", {
          local_id: request.localId,
          tool_call_id: request.toolCallId,
          decision: decision.kind,
        });
      }
      return result;
    };
    const pending = this.askable(answer);
    if (pending === undefined) return;
    const turnId = this.deps.turn?.turnId;
    // Its call is already out, so the turn cannot be set aside and made again.
    if (request.kind === "permission" && request.confirm !== undefined) {
      pending.request(request, answer);
      return;
    }
    // A person answers it in their own right: nothing held here does.
    const own =
      request.kind === "permission" &&
      (request.classifier !== undefined || request.held === true);
    // What is written to another agent, or by the assistant, and an address it
    // is to read on their allow, is always held for its person. Their allow of
    // the very call, given while its turn was parked, is their own answer to
    // it, and the server checks it once more as it is used.
    const grant =
      own &&
      !(
        request.kind === "permission" &&
        request.classifier === undefined &&
        (request.oneCall === true ||
          request.tool.name === CONFIRMED_WEB_READ_REQUEST_TOOL ||
          writesToAgent(request.tool.name))
      )
        ? undefined
        : this.takeGrant(request);
    // Asked in place of auto mode, which refused this call in a parked
    // turn: without the allow carried for it, that refusal stands.
    const refusedBefore =
      request.kind === "permission" && request.refusedBefore === true;
    const refusalStands = () =>
      void answer({
        kind: "cancelled",
        reason: "refused",
        message: REFUSAL_STANDS,
      });
    if (refusedBefore && grant === undefined) {
      refusalStands();
      return;
    }
    const allow =
      grant === undefined && !own ? this.sessionAllowFor(request) : undefined;
    const held =
      grant !== undefined
        ? {
            allow: "grant" as const,
            requestId: grant.request_id,
            // Only a server that names the folder reads one back.
            folder: grant.folder,
          }
        : allow !== undefined
          ? { allow: "session" as const, requestId: allow.requestId }
          : undefined;
    if (held === undefined || turnId === undefined) {
      // The engine waits for a refused call's answer in a hook. Only a
      // server that parks such a wait is sent a checkpoint for it; under
      // any other the request never parks. A held one waits as any ask does.
      pending.request(
        request,
        answer,
        request.kind === "permission" &&
          request.classifier !== undefined &&
          request.held !== true &&
          !this.parksRefused
          ? undefined
          : this.approvalCheckpointer(run),
      );
      return;
    }
    const checked = { withdrawn: false };
    this.checking.set(request.localId, checked);
    if (grant !== undefined) this.grantsInCheck.add(grant);
    void this.allowStands(request, held, turnId, () => checked.withdrawn).then(
      (verdict) => {
        this.checking.delete(request.localId);
        // The turn's end already reported it unused: nothing is left to spend.
        if (grant !== undefined && !this.grantsInCheck.delete(grant)) return;
        // A grant its call never spent stays for the next such call, or is
        // reported unused once its turn is over.
        const unspent = () => {
          if (grant !== undefined) this.grantAnswered(grant, "stale");
        };
        // The run settled the call itself meanwhile: nothing is left to ask.
        if (checked.withdrawn) return unspent();
        const now = this.askable(answer);
        if (now === undefined) return unspent();
        if (this.deps.turn?.turnId !== turnId) {
          void answer({
            kind: "cancelled",
            reason: "interrupt",
            message: "The turn ended before the call was allowed",
          });
          return unspent();
        }
        if (verdict.kind !== "allowed") {
          // Given up here, and its call asked of a person or refused for the
          // limit: never covered by a session allow instead.
          if (grant !== undefined) {
            this.deps.pending?.deliver(grant.request_id, "grant_unused");
          } else {
            this.dropSessionAllow(held.requestId);
          }
          if (verdict.kind === "limited") {
            void answer({
              kind: "cancelled",
              reason: "refused",
              message: verdict.message,
            });
          } else if (refusedBefore) {
            refusalStands();
          } else {
            now.request(request, answer, this.approvalCheckpointer(run));
          }
          return;
        }
        now.bind(
          request.localId,
          held.requestId,
          held.allow === "session" &&
            this.reportsRules &&
            request.kind === "permission"
            ? request.rememberOffer
            : undefined,
        );
        this.deps.turn?.spans.granted(request.localId);
        this.deps.turn?.phases.waitEnded(request.localId);
        if (grant === undefined) {
          void answer({ kind: "selected", optionKind: "allow_once" });
          return;
        }
        void answer({ kind: "selected", optionKind: "allow_once" }).then(
          (result) => {
            // As with a fresh answer: one the run never took allows nothing.
            if (result === "applied" && grant.remember_offer !== undefined) {
              this.holdSessionAllow({
                requestId: grant.request_id,
                rules: grant.remember_offer.map((rule) => ({
                  toolName: rule.tool_name,
                  ...(rule.rule_content === undefined
                    ? {}
                    : { ruleContent: rule.rule_content }),
                })),
              });
            }
            this.grantAnswered(grant, result);
          },
          () => this.grantAnswered(grant, "stale"),
        );
      },
    );
  }

  /**
   * The registry to ask through, or undefined once the request is answered
   * for a worker winding down or a turn being interrupted.
   */
  private askable(
    answer: (decision: ApprovalDecisionPayload) => Promise<AnswerResult>,
  ): PendingRequestRegistry | undefined {
    if (this.deps.stopping !== undefined || this.deps.pending === undefined) {
      void answer({
        kind: "cancelled",
        reason: "shutdown",
        message: "This worker is winding down and cannot ask for approval",
      });
      return undefined;
    }
    // The interrupt voided the turn's callbacks; one raised after it is no
    // different, and asking would only hold the turn open again. A cut at a
    // limit interrupts too.
    const limit = this.deps.turn?.limit;
    if (
      this.deps.turn?.interrupting === true ||
      this.deps.turn?.closed === true ||
      limit !== undefined
    ) {
      void answer({
        kind: "cancelled",
        reason: "interrupt",
        message:
          limit === undefined
            ? "The turn was interrupted"
            : LIMIT_CUTS[limit].pending,
      });
      return undefined;
    }
    return this.deps.pending;
  }

  holdSessionAllow(allow: SessionAllow): void {
    this.dropSessionAllow(allow.requestId);
    this.sessionAllows.push(allow);
    if (this.sessionAllows.length > SESSION_ALLOWS_HELD) {
      this.sessionAllows.shift();
    }
  }

  private dropSessionAllow(requestId: string): void {
    this.sessionAllows = this.sessionAllows.filter(
      (held) => held.requestId !== requestId,
    );
  }

  /** The newest allow whose rules cover what the engine offers for this call. */
  private sessionAllowFor(
    request: ApprovalRequested,
  ): SessionAllow | undefined {
    if (request.kind !== "permission") return undefined;
    const offered = request.rememberOffer ?? [];
    return [...this.sessionAllows]
      .reverse()
      .find((held) => rulesCover(held.rules, offered));
  }

  /**
   * Anything but the gateway's yes is a no: the person is asked again, or
   * the call refused when a caller limit refuses it. A gateway without the
   * check (an older control-host) is a no too. A check the gateway could not
   * decide is asked again within the hold; an answer that comes after it is
   * not taken.
   */
  private async allowStands(
    request: ApprovalRequested,
    allow: {
      allow: "session" | "grant";
      requestId: string;
      folder?: string | null | undefined;
    },
    turnId: string,
    withdrawn: () => boolean,
  ): Promise<AllowVerdict> {
    const gateway = this.deps.options.gateway;
    if (gateway.allowCheck === undefined) return ASK;
    const startedAt = performance.now();
    // Counted too, so a sleep that returns early cannot stretch the hold.
    let slept = 0;
    const left = () =>
      (this.deps.options.timeouts.allowCheckHoldMs ??
        SESSION_ALLOW_UNDECIDED_HOLD_MS) -
      Math.max(performance.now() - startedAt, slept);
    const unconfirmed = (error: unknown) => {
      this.deps.logger.warn("worker.allow_check.unconfirmed", {
        allow: allow.allow,
        approval_request_id: allow.requestId,
        tool_call_id: request.toolCallId,
        error: describe(error),
      });
      return ASK;
    };
    // A session allow a grant left counts on the gateway only once the
    // grant's spending has landed there.
    if (
      allow.allow === "session" &&
      this.deps.pending?.delivering(allow.requestId)
    ) {
      await this.deps.pending.refresh(Math.max(0, left()));
    }
    for (let asked = 0; ; asked += 1) {
      let failure: unknown;
      try {
        const asking = gateway.allowCheck({
          ...this.deps.scope,
          turn_id: turnId,
          allow: allow.allow,
          request_id: allow.requestId,
          tool_call_id: request.toolCallId,
          input_hash: request.inputHash,
          ...(allow.folder === undefined ? {} : { folder: allow.folder }),
        });
        const answer = await within(asking, left());
        if (answer === undefined || left() < 0) {
          return unconfirmed("no answer within the hold");
        }
        this.deps.logger.info("worker.allow_check.checked", {
          allow: allow.allow,
          approval_request_id: allow.requestId,
          tool_call_id: request.toolCallId,
          allowed: answer.allowed,
          ...(answer.caller_limited === undefined
            ? {}
            : { caller_limited: answer.caller_limited.dimension }),
        });
        if (answer.caller_limited !== undefined) {
          return { kind: "limited", message: answer.caller_limited.message };
        }
        return answer.allowed ? { kind: "allowed" } : ASK;
      } catch (error) {
        failure = error;
      }
      const wait = Math.min(
        SESSION_ALLOW_UNDECIDED_BACKOFF_MS[
          Math.min(asked, SESSION_ALLOW_UNDECIDED_BACKOFF_MS.length - 1)
        ] ?? 0,
        left(),
      );
      // A wait that would leave no time to ask again is not taken.
      if (
        !undecidedAllow(failure) ||
        left() - wait <= 0 ||
        this.deps.ownerLost ||
        withdrawn()
      ) {
        return unconfirmed(failure);
      }
      this.deps.logger.info("worker.allow_check.undecided", {
        allow: allow.allow,
        approval_request_id: allow.requestId,
        tool_call_id: request.toolCallId,
        retry_in_ms: wait,
      });
      await this.deps.sleep(wait);
      slept += wait;
      if (
        this.deps.ownerLost ||
        withdrawn() ||
        this.deps.turn?.turnId !== turnId
      ) {
        return unconfirmed(failure);
      }
    }
  }

  /**
   * Captures the run as it waits on a person, holding the checkpoint lease
   * until the registration that carries it is settled; undefined when the
   * run takes no such checkpoints.
   */
  private approvalCheckpointer(run: AgentRun): ApprovalCheckpointer {
    return async (waiting) => {
      const { effective } = await run.ready();
      if (
        !effective.approvalCheckpoint ||
        this.deps.mirrorError !== undefined
      ) {
        return null;
      }
      const scope = { ...this.deps.scope };
      if (scope.turn_id === null || this.deps.pending === undefined)
        return null;
      if (Buffer.byteLength(JSON.stringify(waiting)) > PARKED_STATE_MAX_BYTES) {
        return null;
      }
      const { lease, preparation } = await run.leaseCheckpoint("approval_wait");
      if (lease === null) {
        this.deps.logger.info("worker.approval_checkpoint.skipped", {
          reason: preparation.reason,
          detail: preparation.detail,
        });
        return null;
      }
      // Taken with the lease: an answer applied after this may have let a
      // tool run that the capture does not hold.
      const answersThrough = this.deps.pending.answersThrough;
      // Past it the capture is dropped and nothing carries it, so its
      // uploads stop waiting out a busy store then, not at the attempt's end.
      // A timeout signal holds no timer that a capture done early must clear.
      const startedAt = performance.now();
      const deadline = AbortSignal.timeout(
        this.deps.options.approvalCheckpointMs ?? APPROVAL_CHECKPOINT_MS,
      );
      const late = new Promise<"late">((resolve) => {
        deadline.addEventListener("abort", () => resolve("late"));
      });
      let ref: CheckpointRef | null | "late";
      try {
        ref = await Promise.race([
          this.deps.checkpoints.capture(preparation, {
            scope,
            recheck: () => run.prepareCheckpoint("approval_wait"),
            workerState: { pendingApprovals: waiting },
            point: "approval_wait",
            abandoned: AbortSignal.any([
              this.deps.abandonment.signal,
              deadline,
            ]),
          }),
          late,
        ]);
      } catch (error) {
        lease.release();
        this.deps.logger.warn("worker.approval_checkpoint.failed", {
          reason: describe(error),
        });
        return { failed: "capture_failed" };
      }
      const elapsedMs = Math.round(performance.now() - startedAt);
      if (ref === null || ref === "late") {
        // Nothing carries it, so nothing can commit it.
        lease.release();
        this.deps.logger.warn("worker.approval_checkpoint.skipped", {
          reason: ref === null ? "capture_refused" : "deadline",
          elapsed_ms: elapsedMs,
        });
        return {
          failed: ref === null ? "capture_failed" : "capture_timed_out",
        };
      }
      this.deps.logger.info("worker.approval_checkpoint.captured", {
        revision: ref.revision,
        elapsed_ms: elapsedMs,
      });
      const manifestRef = ref.manifest_ref;
      let settled = false;
      return {
        ref: { ...ref, answers_through: answersThrough },
        settle: (maybeCommitted) => {
          if (settled) return;
          settled = true;
          // The hold goes up before the lease comes down: no tool starts
          // in between unguarded.
          if (maybeCommitted) this.guardAdmissions(run, manifestRef);
          lease.release();
        },
      };
    };
  }

  /**
   * Before the run admits its next tool: voids `manifestRef` and any taken
   * meanwhile, and judges a boundary stop asked of it (boundary-stop.ts).
   */
  private guardAdmissions(run: AgentRun, manifestRef?: string): void {
    if (manifestRef !== undefined) this.approvalCheckpoints.push(manifestRef);
    if (this.admissionHold !== undefined) return;
    if (run.holdAdmission === undefined) {
      throw new Error(
        "An approval checkpoint was taken from a run that admits tools through no gate a host can hold",
      );
    }
    const hold = run.holdAdmission(async () => {
      do {
        for (const next of [...this.approvalCheckpoints]) {
          await this.deps.options.gateway.invalidateApprovalCheckpoint({
            ...this.deps.scope,
            manifest_ref: next,
          });
          this.approvalCheckpoints = this.approvalCheckpoints.filter(
            (ref) => ref !== next,
          );
        }
        await atToolBoundary(this.boundaryGate(run));
      } while (this.approvalCheckpoints.length > 0);
      if (
        this.admissionHold === hold &&
        this.deps.turn?.boundaryStop === undefined
      ) {
        this.admissionHold = undefined;
        hold.release();
      }
    });
    this.admissionHold = hold;
  }

  /**
   * For a worker told to stop: asks the turn the engine has to stop before its
   * next tool, so it goes on in another worker from its checkpoint. One that
   * reaches no tool in time ends as it would have.
   */
  standForDrain(run: AgentRun): void {
    const { turn } = this.deps;
    if (turn?.sent !== true || turn.closed) return;
    this.boundaryGate(run).stand(DRAIN_STOP_REASON);
  }

  boundaryGate(run: AgentRun): BoundaryGateHost {
    return boundaryGateOf<Turn>({
      logger: this.deps.logger,
      turn: () => this.deps.turn,
      guard: () => this.guardAdmissions(run),
      // The drain its ask came with is the one stop that still cuts at a
      // boundary, so the turn goes on in another worker.
      stopping: (reason) =>
        this.deps.stopping !== undefined &&
        !(reason === DRAIN_STOP_REASON && this.deps.stopping.kind === "drain"),
      waitingOnPerson: () => this.deps.pending?.outstanding ?? 0,
      readiness: () => parkReadinessOf(run, this.deps.mirrorError),
      uncovered: (resume, ask) =>
        stopUncovered(run, resume, this.deps.options, ask),
      refresh: async () =>
        this.deps.pending?.refresh(this.deps.options.timeouts.requestTimeoutMs),
      declined: (turn) => this.deps.pending?.declineBoundaryStop(turn.turnId),
      interrupt: (turn) => this.interrupt(run, turn),
    });
  }

  private interrupt(run: AgentRun, turn: Turn): void {
    turn.interrupting = true;
    turn.interruptStartedAt = performance.now();
    this.deps.armInterruptGrace(turn);
    this.deps.sendInterrupt(run, turn);
  }

  /**
   * A request held live expired: the turn ends there, on the interrupt's own
   * terms, rather than let the model go on without the answer.
   */
  endExpiredWait(run: AgentRun | undefined): void {
    const { turn, pending, logger } = this.deps;
    if (run === undefined || turn === undefined || !cuttable(turn)) return;
    turn.waitExpired = true;
    logger.info("worker.turn.wait_expired", { turn_id: turn.turnId });
    pending?.cancelAll("interrupt", "Another request expired unanswered");
    this.interrupt(run, turn);
  }

  /** The turn is over: what it waited on can no longer be resumed from. */
  endApprovalCheckpoints(): void {
    this.approvalCheckpoints = [];
    this.admissionHold?.release();
    this.admissionHold = undefined;
  }

  /**
   * What the engine is told with the turn's input: the calls it is to ask
   * about in auto mode's place, and those it is to refuse. A call allowed
   * under another policy is among the first: no grant answers its ask, so
   * the refusal stands instead of auto mode judging the call afresh.
   */
  carriedAnswers(
    turn: Turn,
  ): CarriedAnswers & Pick<AgentInput, "bringsAllows"> {
    const grants = this.grants.filter((grant) => grant.turn_id === turn.turnId);
    const allows = grants
      .filter((grant) => grant.refused_call === true)
      .map((grant) => ({ inputHash: grant.input_hash, folder: grant.folder }));
    const refused = turn.refusedCalls?.map((call) => ({
      inputHash: call.input_hash,
      outcome: call.outcome,
    }));
    return {
      ...(grants.length === 0 ? {} : { bringsAllows: true }),
      ...(allows.length === 0 ? {} : { refusedCallAllows: allows }),
      ...(refused === undefined ? {} : { refusedCalls: refused }),
    };
  }

  // Answered under another policy, or under none this worker can compare:
  // no call spends it.
  private underPolicy(grant: PermissionGrant): boolean {
    return (
      this.policyDigest === undefined ||
      grant.policy_digest === this.policyDigest
    );
  }

  /**
   * The allow a parked request was answered with, spent on the first call
   * of the resumed turn with the same tool and arguments. A second such
   * call, or one with other arguments, is asked again. An allow for a call
   * auto mode refused answers only the ask made in that refusal's place,
   * and that ask takes no other. Where the call depends on its folder the
   * allow is for that folder, unless it was given for the whole session.
   */
  private takeGrant(request: ApprovalRequested): PermissionGrant | undefined {
    const turn = this.deps.turn;
    if (turn === undefined || request.kind !== "permission") return undefined;
    const index = this.grants.findIndex(
      (grant) =>
        grant.turn_id === turn.turnId &&
        grant.tool === request.tool.name &&
        grant.input_hash === request.inputHash &&
        (grant.refused_call === true) === (request.refusedBefore === true) &&
        this.underPolicy(grant) &&
        (grant.remember_offer !== undefined ||
          allowCoversFolder(
            request.tool.name,
            request.tool.input,
            grant.folder,
            request.folderHidden === true ? undefined : request.folder,
          )),
    );
    if (index === -1) return undefined;
    return this.grants.splice(index, 1)[0];
  }

  /**
   * A stale allow never reached the engine, so the grant is still there for
   * the next such call, or unused if its turn is already over. An unknown
   * one may have let the tool run, so it counts as spent.
   */
  private grantAnswered(grant: PermissionGrant, result: AnswerResult): void {
    if (result !== "stale") {
      this.deps.logger.info("worker.grant.consumed", {
        turn_id: grant.turn_id,
        approval_request_id: grant.request_id,
      });
      this.deps.pending?.deliver(grant.request_id, "grant_consumed");
      return;
    }
    if (
      this.deps.turn?.turnId === grant.turn_id &&
      this.deps.turn.closed !== true
    ) {
      this.grants.push(grant);
      return;
    }
    this.deps.pending?.deliver(grant.request_id, "grant_unused");
  }

  /** What the turn did not spend is reported unused, once it is finalized. */
  dropGrants(turnId: string): void {
    for (const grant of this.grants.filter((g) => g.turn_id === turnId)) {
      this.deps.pending?.deliver(grant.request_id, "grant_unused");
    }
    for (const grant of this.grantsInCheck) {
      if (grant.turn_id !== turnId) continue;
      this.grantsInCheck.delete(grant);
      this.deps.pending?.deliver(grant.request_id, "grant_unused");
    }
    this.grants = this.grants.filter((grant) => grant.turn_id !== turnId);
  }
}
