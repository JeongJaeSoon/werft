import { randomUUID } from "node:crypto";
import {
  type CheckpointRef,
  type ControlIntent,
  type ParkedDelivery,
  PENDING_SETTLEMENTS_MAX,
  type PendingQuestion,
  type PendingRememberRule,
  type PendingSettlement,
  type PostSessionAnswerRequest,
  pendingQuestionSchema,
  questionAnswerMismatch,
  quotedText,
  type RegisterPendingRequest,
  type RepositoryAttachOrder,
  type RepositoryAttachResult,
  type SurfaceKind,
  type TurnFile,
  type WorkerScope,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  readAgentError,
} from "@werft-ai/contracts/agent-error";
import {
  type AnswerResult,
  type ApprovalDecisionPayload,
  type ApprovalRequested,
  type CancelReason,
  isOwnershipLost,
  isRetryable,
  type ParkedApproval,
  type RememberRule,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { maskOrWithhold, WIRE_VALUES } from "@werft-ai/system";

import { WORKER_CAPABILITIES } from "./capabilities.ts";
import { messageOf } from "./message-of.ts";
import { settledWithin } from "./waits.ts";

export type PendingRequestsOptions = {
  gateway: Pick<WorkerGatewayClient, "registerPending" | "pendingControl">;
  /**
   * Resolves once the tool call this request is about, and every event
   * published before it, is stored. The gateway writes the `question` event
   * itself when it registers the request, so without this it could land
   * ahead of the call that raised it.
   */
  eventsStored: (toolUseId: string, askedAt: number) => Promise<void>;
  scope: () => WorkerScope;
  /**
   * How long this worker holds a callback the gateway has not registered.
   * Once it has, the gateway's own expiry replaces this, longer or shorter:
   * the installation's wait, saved in the console, is the API's alone.
   */
  timeoutMs: number;
  onOwnershipLost?: (error: unknown) => void;
  /**
   * A control intent the gateway holds for this attempt; repeated each poll
   * until it is settled. `answered` says the same poll applied an answer
   * first, which is what changes a park's premise.
   */
  onControl?: (control: ControlIntent, poll: { answered: boolean }) => void;
  /** Every poll that was answered, with the control it carried, if any. */
  onPolled?: (control: ControlIntent | null) => void;
  /**
   * Repositories the agent attached for this worker to fetch; repeated each
   * poll until `reportAttached` has reported them.
   */
  onAttachments?: (orders: RepositoryAttachOrder[]) => void;
  // Observation only: the registry never waits on it.
  onDecided?: (decided: PendingDecided) => void;
  /** A request expired unanswered, and its call was told so. */
  onExpired?: () => void;
  /**
   * An allow for the session, held by the host instead of the engine: the
   * engine gets the plain allow, and later calls are asked again unless
   * the host covers them.
   */
  onSessionAllow?: (allow: SessionAllow) => void;
  /**
   * Lays out the files that came with an answer, and answers what the engine
   * is told of them beside it.
   */
  filesOf?: (files: readonly TurnFile[]) => Promise<string | undefined>;
  /** The run's permission policy, registered with each permission request. */
  policyDigest?: string;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type SessionAllow = {
  /** The request the allow answered; the gateway judges its giver again. */
  requestId: string;
  rules: readonly RememberRule[];
};

export type PendingDecided = {
  requestId: string;
  localId: string;
  toolCallId: string;
  kind: "permission" | "question";
  decision: string;
  answerSurface?: SurfaceKind;
};

/** What the refusal tells the agent itself, where the server wrote one. */
function toldByServer(
  error: WorkerGatewayRequestError,
): AgentError | undefined {
  const words = maskOrWithhold(messageOf(error));
  const at = words.indexOf('{"error":');
  if (at !== -1) {
    try {
      const told = readAgentError(JSON.parse(words.slice(at)).error);
      if (told !== null) return told;
    } catch {
      // Not one after all: the row's own words do.
    }
  }
  return error.code === "NO_APPROVER" ? agentError("NO_APPROVER") : undefined;
}

/** The server's words of a failure, without secrets; none for any other. */
const serverWords = (error: unknown): string =>
  error instanceof WorkerGatewayRequestError
    ? `: ${maskOrWithhold(messageOf(error))}`
    : "";

function decisionLabel(decision: ApprovalDecisionPayload): string {
  switch (decision.kind) {
    case "cancelled":
      return decision.reason;
    case "answered":
      return "answered";
    default:
      return decision.optionKind.startsWith("allow") ? "allow" : "deny";
  }
}

type Settled = Omit<PendingSettlement, "request_id">;

/**
 * An approval-wait checkpoint captured for a request, its lease still held.
 * `settle` ends that lease: with `maybeCommitted` once a registration that
 * carried it may have landed, which the caller answers by guarding every
 * later tool admission against it first.
 */
export type ApprovalCapture = {
  ref: CheckpointRef & { answers_through: number };
  settle(maybeCommitted: boolean): void;
};

/** A capture was tried and left the request without a checkpoint. */
export type ApprovalCaptureFailed = {
  failed: Exclude<
    NonNullable<RegisterPendingRequest["checkpoint_failure"]>,
    "verification_failed"
  >;
};

/**
 * Takes a checkpoint of the run as it waits on `waiting`; null when none is
 * tried, and why not when one was tried and failed.
 */
export type ApprovalCheckpointer = (
  waiting: ParkedApproval[],
) => Promise<ApprovalCapture | ApprovalCaptureFailed | null>;

const CANCELLED: Settled = { outcome: "cancelled" };
const PARK_CANCELLED: Settled = { outcome: "cancelled", reason: "park" };

type Pending = {
  kind: "permission" | "question";
  questions: PendingQuestion[];
  /** The arguments as the engine sent them, for a park to keep. */
  rawInput: unknown;
  inputHash: string;
  localId: string;
  /** The rules registered as offered for the session; the answer names them back. */
  rememberOffer: readonly { toolName: string; ruleContent?: string }[];
  /** The gateway holds its row. */
  registered: boolean;
  /**
   * Auto mode refused its call and the host gave no way to checkpoint the
   * wait: the server does not park such a call, and would hand its allow
   * to no resumed turn.
   */
  refusedCall: boolean;
  /**
   * An MCP server asks about a call already out: unanswered, the server is
   * told no and the turn goes on.
   */
  turnGoesOn: boolean;
  tool: string;
  toolCallId: string;
  settle: (decision: ApprovalDecisionPayload) => Promise<AnswerResult>;
  /** On `performance.now`: a wall-clock jump must not move it. */
  openedAt: number;
  deadline: number;
  timer: ReturnType<typeof setTimeout> | undefined;
};

/** The request one of the run's asks was answered by. */
export type BoundRequest = {
  requestId: string;
  /** Those offered for a call an allow kept for the session covered. */
  rules?: readonly RememberRule[] | undefined;
};

export const rememberRuleOnWire = (
  rule: RememberRule,
): PendingRememberRule => ({
  tool_name: rule.toolName,
  ...(rule.ruleContent === undefined ? {} : { rule_content: rule.ruleContent }),
});

const REQUEST_IDS_REMEMBERED = 1_000;
const FILES_NOT_LAID_OUT =
  "The files attached to this message could not be read. Say so in your answer.";
const DEFAULT_POLL_INTERVAL_MS = 1_000;
const MAX_REGISTER_BACKOFF_MS = 30_000;

/**
 * The turn's pending-request map. Each `canUseTool` callback is registered
 * with the gateway under an id this worker mints — the gateway writes its
 * `question` event with the row — then held until its own answer arrives — never a single waiting
 * slot, because one assistant message can ask several things at once and
 * answers come back in any order.
 *
 * Nothing here decides on the caller's behalf: a request whose answer never
 * comes is denied when it expires, for the host to end the turn there, and so
 * is one whose answer does not fit it. How
 * each request ended goes back to the gateway, so the answer's receipt says
 * whether it reached the engine.
 */
export class PendingRequestRegistry {
  private readonly options: PendingRequestsOptions;
  private readonly pending = new Map<string, Pending>();
  private readonly bound = new Map<string, BoundRequest>();
  // Unsent settlements; a poll removes only what it carried, once it lands.
  private readonly settlements = new Map<string, Settled>();
  // Answers handed to the run whose outcome waits on what the run says.
  private readonly answering = new Map<string, Promise<void>>();
  // Unsent deliveries of parked answers, resent the same way.
  private readonly deliveries = new Map<string, ParkedDelivery["outcome"]>();
  // Unsent attachment fetch results by request receipt, resent the same way.
  private readonly attachResults = new Map<string, RepositoryAttachResult>();
  // Handed to a park: their rows stay open for the turn that resumes them,
  // so nothing this worker learns of them is settled.
  private readonly parked = new Set<string>();
  // Registrations still in flight, including ones whose callback has closed
  // but whose row may or may not exist yet.
  private readonly registering = new Set<Promise<void>>();
  private answersAfter = 0;
  private polling: Promise<void> | undefined;
  private stopped = false;
  private watching = false;
  // A refresh needs a round that starts after it asks, so the loop is woken
  // from its sleep rather than waited out.
  private roundsStarted = 0;
  private roundWaiters: Array<{ round: number; resolve: () => void }> = [];
  private again = false;
  private wakeSleep: (() => void) | undefined;
  // Registrations carry `timed_park` until a server older than it refuses
  // the field; one it took says the server also takes a `not_now` decline.
  private offersTimedPark = true;
  private timedParkTaken = false;
  // Requests name their folder until a server older than it refuses the field.
  private sendsFolder = true;
  // As the folder, for how many calls auto mode refused.
  private sendsLimit = true;
  // And for the subagent that made the call.
  private sendsSubagent = true;
  // The turn whose boundary stop this worker declined, until a poll says so.
  private stopDeclined: string | undefined;

  constructor(options: PendingRequestsOptions) {
    this.options = options;
  }

  get outstanding(): number {
    return this.pending.size;
  }

  /** The last answer sequence this worker took and applied. */
  get answersThrough(): number {
    return this.answersAfter;
  }

  /**
   * Registers one approval the run asked for; `answer` is called at most
   * once, with whatever settles it, and never after `withdraw`. What it
   * resolves with decides whether an answer is reported as answered.
   */
  request(
    request: ApprovalRequested,
    answer: (decision: ApprovalDecisionPayload) => Promise<AnswerResult>,
    checkpointer?: ApprovalCheckpointer,
  ): void {
    if (this.stopped) {
      void answer({
        kind: "cancelled",
        reason: "shutdown",
        message: "This worker is no longer taking requests",
      });
      return;
    }
    const requestId = `${WIRE_VALUES.approvalRequestId.prefix}${randomUUID()}`;
    this.bind(request.localId, requestId);
    this.pending.set(requestId, {
      kind: request.kind,
      questions: request.kind === "question" ? request.questions : [],
      rawInput: request.tool.input,
      inputHash: request.inputHash,
      localId: request.localId,
      rememberOffer:
        request.kind === "permission" ? (request.rememberOffer ?? []) : [],
      registered: false,
      refusedCall:
        request.kind === "permission" &&
        request.classifier !== undefined &&
        checkpointer === undefined,
      turnGoesOn:
        request.kind === "permission" && request.confirm !== undefined,
      tool: request.tool.name,
      toolCallId: request.toolCallId,
      settle: answer,
      openedAt: performance.now(),
      deadline: performance.now() + this.options.timeoutMs,
      timer: undefined,
    });
    this.arm(requestId);
    const capture = checkpointer?.(this.peekParked());
    const registration = this.register(requestId, request, capture).finally(
      () => this.registering.delete(registration),
    );
    this.registering.add(registration);
  }

  bind(
    localId: string,
    requestId: string,
    rules?: readonly RememberRule[],
  ): void {
    this.bound.delete(localId);
    this.bound.set(localId, { requestId, rules });
    if (this.bound.size > REQUEST_IDS_REMEMBERED) {
      const [oldest] = this.bound.keys();
      if (oldest !== undefined) this.bound.delete(oldest);
    }
  }

  requestOf(localId: string): BoundRequest | undefined {
    return this.bound.get(localId);
  }

  /** The run settled one itself, its call aborted: nothing is answered, the gateway is told. */
  withdraw(localId: string): void {
    for (const [requestId, entry] of this.pending) {
      if (entry.localId === localId) {
        this.drop(requestId, CANCELLED);
        return;
      }
    }
  }

  /** Cancels everything still waiting; used by drain and by ownership loss. */
  cancelAll(reason: Exclude<CancelReason, "expired">, message: string): void {
    for (const requestId of [...this.pending.keys()]) {
      this.close(requestId, { kind: "cancelled", reason, message });
    }
  }

  /** A request waits for a call auto mode refused that no park can keep. */
  get holdsRefusedCall(): boolean {
    return [...this.pending.values()].some((entry) => entry.refusedCall);
  }

  /**
   * Every request waiting is registered and every outcome owed the gateway
   * has gone out, so the rows a park leaves open are exactly the ones held
   * here.
   */
  /** A server took this worker's `timed_park`, so it knows `not_now`. */
  get takesTimedPark(): boolean {
    return this.timedParkTaken;
  }

  get parkReady(): boolean {
    return (
      this.pending.size > 0 &&
      this.registering.size === 0 &&
      this.answering.size === 0 &&
      this.settlements.size === 0 &&
      [...this.pending.values()].every((entry) => entry.registered)
    );
  }

  /**
   * Hands every waiting request to a park: each callback is cancelled for
   * it and none is settled, so its row stays open for the finalize to park.
   * An answer that comes for one later is the resumed turn's to take.
   */
  park(): ParkedApproval[] {
    const parked = this.peekParked();
    const handed = [...this.pending.values()];
    for (const requestId of this.pending.keys()) this.parked.add(requestId);
    this.pending.clear();
    for (const entry of handed) {
      clearTimeout(entry.timer);
      void entry.settle({ kind: "cancelled", reason: "park" });
    }
    return parked;
  }

  /** What `park` would hand over, without touching anything. */
  peekParked(): ParkedApproval[] {
    return [...this.pending].map(([requestId, entry]) => ({
      input: entry.rawInput,
      inputHash: entry.inputHash,
      kind: entry.kind,
      requestId,
      tool: entry.tool,
      toolCallId: entry.toolCallId,
    }));
  }

  /**
   * The park did not take: the turn ended some other way, and what it held
   * is settled as cancelled after all.
   */
  unpark(): void {
    for (const requestId of this.parked) {
      this.settlements.set(requestId, PARK_CANCELLED);
    }
    this.parked.clear();
    this.poll();
  }

  /** How a parked request's answer reached this turn, resent until a poll lands. */
  deliver(requestId: string, outcome: ParkedDelivery["outcome"]): void {
    this.deliveries.set(requestId, outcome);
    this.poll();
  }

  /** Whether a delivery for the request is still waiting for a poll to land. */
  delivering(requestId: string): boolean {
    return this.deliveries.has(requestId);
  }

  /** How an attachment's fetch ended, resent until a poll lands. */
  reportAttached(result: RepositoryAttachResult): void {
    this.attachResults.set(result.receipt_id, result);
    this.poll();
  }

  /** The turn's boundary stop will not be acted on; resent until a poll lands. */
  declineBoundaryStop(turnId: string): void {
    this.stopDeclined = turnId;
    this.poll(true);
  }

  /** One poll now, answers applied, settled once it has answered or `timeoutMs` has passed. */
  async refresh(timeoutMs: number): Promise<void> {
    const round = new Promise<void>((resolve) => {
      this.roundWaiters.push({ round: this.roundsStarted + 1, resolve });
    });
    this.again = true;
    this.wakeSleep?.();
    this.poll(true);
    await settledWithin(round, timeoutMs);
  }

  /**
   * Gives the registrations still in flight and the settlements still unsent
   * one bounded chance to land, so a shutdown tells the gateway what happened
   * to what it holds instead of leaving receipts unknown.
   */
  async flush(timeoutMs: number): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    if (this.registering.size > 0) {
      await settledWithin(Promise.all(this.registering), timeoutMs);
    }
    if (this.answering.size > 0) {
      await settledWithin(
        Promise.all(this.answering.values()),
        deadline - performance.now(),
      );
    }
    if (
      this.settlements.size === 0 &&
      this.deliveries.size === 0 &&
      this.attachResults.size === 0
    ) {
      return;
    }
    this.poll();
    if (this.polling !== undefined) {
      await settledWithin(this.polling, deadline - performance.now());
    }
  }

  /**
   * Ends every retry and poll this registry runs. Called once nothing more
   * will be said to the gateway: after the final flush, or on owner loss.
   */
  stop(): void {
    this.stopped = true;
  }

  /**
   * Keeps polling at the answer interval while a turn is in flight, callbacks
   * or not: an interrupt has to reach the turn within seconds, and the
   * heartbeat's hint comes only once per beat.
   */
  watch(on: boolean): void {
    this.watching = on;
    if (on) this.poll(true);
  }

  /**
   * Asks the gateway now rather than at the next interval. `force` asks once
   * even with nothing held here: the gateway can hold an answer for a request
   * whose registration outcome this worker never learned.
   */
  poll(force = false): void {
    if (this.polling !== undefined || this.stopped) return;
    if (
      !force &&
      this.pending.size === 0 &&
      this.settlements.size === 0 &&
      this.deliveries.size === 0 &&
      this.attachResults.size === 0
    ) {
      return;
    }
    this.polling = this.pollLoop(force).finally(() => {
      this.polling = undefined;
    });
  }

  private arm(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => {
        this.close(requestId, {
          kind: "cancelled",
          reason: "expired",
          message: `No answer arrived within ${Math.round((entry.deadline - entry.openedAt) / 1000)}s`,
        });
        if (!entry.turnGoesOn) this.options.onExpired?.();
      },
      Math.max(0, entry.deadline - performance.now()),
    );
  }

  /**
   * A cancel is settled as one at once, with its reason; anything else waits
   * on what the run says it did with it.
   */
  private close(
    requestId: string,
    decision: ApprovalDecisionPayload,
    answerSurface?: SurfaceKind,
    onApplied?: () => void,
    files?: readonly TurnFile[],
  ): void {
    const waiting = this.pending.get(requestId);
    if (waiting !== undefined) {
      try {
        this.options.onDecided?.({
          requestId,
          localId: waiting.localId,
          toolCallId: waiting.toolCallId,
          kind: waiting.kind,
          decision: decisionLabel(decision),
          ...(answerSurface === undefined ? {} : { answerSurface }),
        });
      } catch {
        // Telemetry must not hold back the answer the engine is waiting for.
      }
    }
    if (decision.kind === "cancelled") {
      void this.drop(
        requestId,
        decision.reason === "expired"
          ? { outcome: "expired" }
          : { outcome: "cancelled", reason: decision.reason },
      )?.settle(decision);
      return;
    }
    const entry = this.drop(requestId, undefined);
    if (entry === undefined) return;
    // A stale answer never reached the engine. An unknown one may have, and
    // calling it cancelled could hide a tool that ran, so it stays answered
    // and says so.
    const answering = (
      files === undefined
        ? entry.settle(decision)
        : this.withFiles(decision, files).then((told) => entry.settle(told))
    )
      .then(
        (result): Settled =>
          result === "stale"
            ? { outcome: "cancelled", answer_result: result }
            : { outcome: "answered", answer_result: result },
        (): Settled => CANCELLED,
      )
      .then((settled) => {
        this.answering.delete(requestId);
        this.settlements.set(requestId, settled);
        if (settled.answer_result === "applied") onApplied?.();
        this.poll();
      });
    this.answering.set(requestId, answering);
  }

  /** The answer with what the engine is told of the files it came with. */
  private async withFiles(
    decision: ApprovalDecisionPayload,
    files: readonly TurnFile[],
  ): Promise<ApprovalDecisionPayload> {
    if (decision.kind !== "answered") return decision;
    const line = await this.options
      .filesOf?.(files)
      .catch(() => FILES_NOT_LAID_OUT);
    const last = decision.answers.at(-1);
    if (line === undefined || last === undefined) return decision;
    const free_text = [last.free_text, line]
      .filter((text) => text !== undefined)
      .join("\n\n");
    return {
      ...decision,
      answers: [...decision.answers.slice(0, -1), { ...last, free_text }],
    };
  }

  /**
   * Ends the request without answering the run; returns what it held.
   * Without an outcome, the caller records one once it knows it.
   */
  private drop(
    requestId: string,
    settled: Settled | undefined,
  ): Pending | undefined {
    const entry = this.pending.get(requestId);
    if (entry === undefined) return undefined;
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    if (settled === undefined) return entry;
    this.settlements.set(requestId, settled);
    this.poll();
    return entry;
  }

  /** No word for it yet, here or on its way. */
  private unsettled(requestId: string): boolean {
    return !this.settlements.has(requestId) && !this.answering.has(requestId);
  }

  private async register(
    requestId: string,
    request: ApprovalRequested,
    capturing?: Promise<ApprovalCapture | ApprovalCaptureFailed | null>,
  ): Promise<void> {
    let capture: ApprovalCapture | null = null;
    let failure: RegisterPendingRequest["checkpoint_failure"];
    // A call that carried the checkpoint and did not come back refused may
    // have committed it, whatever this worker heard.
    let carried = false;
    try {
      const captured = (await capturing?.catch(() => null)) ?? null;
      if (captured !== null && "failed" in captured) failure = captured.failed;
      else capture = captured;
      const checkpoint = () =>
        capture === null
          ? failure === undefined
            ? {}
            : { checkpoint_failure: failure }
          : { checkpoint: capture.ref };
      await this.registerWith(requestId, request, checkpoint, {
        mayHaveLanded: () => {
          if (capture !== null) carried = true;
        },
        refused: () => {
          capture?.settle(carried);
          capture = null;
          failure = "verification_failed";
        },
        closed: () => capture?.settle(carried),
      });
    } finally {
      capture?.settle(carried);
    }
  }

  private async registerWith(
    requestId: string,
    request: ApprovalRequested,
    /** What the next call carries about the approval-wait checkpoint. */
    checkpoint: () => Pick<
      RegisterPendingRequest,
      "checkpoint" | "checkpoint_failure"
    >,
    on: {
      mayHaveLanded(): void;
      /** The gateway refused the checkpoint; the request goes on without it. */
      refused(): void;
      /** The callback is gone while the registration may still be retried. */
      closed(): void;
    },
  ): Promise<void> {
    const tool = request.tool.name;
    const toolUseId = request.toolCallId;
    const sleep = this.options.sleep ?? ((ms: number) => Bun.sleep(ms));
    const interval = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    // The run's redacted copy is published as it is, so a question that no
    // longer parses is refused rather than shown some other way.
    const shown =
      request.kind === "question"
        ? pendingQuestionSchema.array().min(1).safeParse(request.questions).data
        : undefined;
    if (request.kind === "question" && shown === undefined) {
      this.close(requestId, {
        kind: "cancelled",
        reason: "refused",
        message: "The question cannot be shown without its redacted values",
      });
      return;
    }
    const body: RegisterPendingRequest["request"] =
      request.kind === "permission"
        ? {
            kind: "permission",
            tool,
            input: request.display,
            ...(request.rememberOffer === undefined ||
            request.rememberOffer.length === 0
              ? {}
              : {
                  remember_offer: request.rememberOffer.map(rememberRuleOnWire),
                }),
            ...(request.acceptsNote === true ? { accepts_note: true } : {}),
            ...(request.classifier === undefined
              ? {}
              : { classifier: request.classifier }),
            ...(request.confirm === undefined
              ? {}
              : { confirm: request.confirm }),
            ...(this.options.policyDigest === undefined
              ? {}
              : { policy_digest: this.options.policyDigest }),
          }
        : { kind: "question", questions: shown ?? [] };
    const folder = request.kind === "permission" ? request.folder : undefined;
    const limit =
      request.kind === "permission" ? request.classifierLimit : undefined;
    const subagent =
      request.kind === "permission" ? request.subagent : undefined;
    const turnId = this.options.scope().turn_id;
    if (turnId === null) {
      this.close(requestId, {
        kind: "cancelled",
        reason: "refused",
        message: "No turn is running to ask in",
      });
      return;
    }
    try {
      await this.options.eventsStored(toolUseId, request.askedAt);
    } catch (error) {
      this.close(requestId, {
        kind: "cancelled",
        reason: "refused",
        message: `The events before this request could not be stored${serverWords(error)}`,
      });
      this.settlements.delete(requestId);
      return;
    }
    // Once a call has gone out, a closed callback does not end the loop: the
    // row may exist without this worker knowing, answerable by anyone who
    // lists it. Only an outcome the gateway states — registered, refused, or
    // this worker gone — ends it.
    let sent = false;
    let backoff = interval;
    while (!this.stopped && (sent || this.pending.has(requestId))) {
      if (sent && !this.pending.has(requestId)) on.closed();
      sent = true;
      const carried = checkpoint();
      const timedPark = this.offersTimedPark;
      const placed =
        body.kind === "permission" && folder !== undefined && this.sendsFolder;
      const counted =
        body.kind === "permission" && limit !== undefined && this.sendsLimit;
      const named =
        body.kind === "permission" &&
        subagent !== undefined &&
        this.sendsSubagent;
      try {
        const response = await this.options.gateway.registerPending({
          ...this.options.scope(),
          turn_id: turnId,
          request_id: requestId,
          input_hash: request.inputHash,
          request: {
            ...body,
            ...(placed ? { folder } : {}),
            ...(counted ? { classifier_limit: limit } : {}),
            ...(named ? { subagent } : {}),
          } as RegisterPendingRequest["request"],
          // Hands the question event to the gateway, so it needs one that
          // reads `announce`: the API ships before the worker image that
          // sends it (the request schema is strict).
          announce: { tool_use_id: toolUseId, tool },
          ...carried,
          ...(timedPark ? { timed_park: true } : {}),
        });
        if (timedPark) this.timedParkTaken = true;
        on.mayHaveLanded();
        const entry = this.pending.get(requestId);
        if (entry === undefined) {
          // The settlement may have gone out before the row existed and been
          // ignored; the gateway keeps whichever word reached it first.
          if (this.unsettled(requestId)) {
            this.settlements.set(requestId, CANCELLED);
          }
          this.poll();
          return;
        }
        // The server's expiry, not the local timeout: waiting past it only
        // holds the engine for answers that can no longer be given, and
        // giving up before it denies one the owner may still send. The
        // margin lets an answer taken just before it still be picked up.
        entry.registered = true;
        entry.deadline =
          performance.now() + response.expires_in_ms + 2 * interval;
        this.arm(requestId);
        this.poll();
        return;
      } catch (error) {
        if (isOwnershipLost(error)) {
          this.options.onOwnershipLost?.(error);
          this.cancelAll("shutdown", "This worker no longer owns the session");
          this.stop();
          return;
        }
        // The checkpoint did not verify, and nothing was written: the
        // request is registered without one, saying so, and a crash leaves
        // its turn as it always did.
        if (
          carried.checkpoint !== undefined &&
          error instanceof WorkerGatewayRequestError &&
          error.code === "CHECKPOINT_UNAVAILABLE"
        ) {
          on.refused();
          continue;
        }
        // A server older than `subagent`, `classifier_limit`, `folder` or
        // `timed_park` refuses the strict body and wrote nothing: this worker
        // asks without it from now on, the newer field first.
        if (
          (named || counted || placed || timedPark) &&
          error instanceof WorkerGatewayRequestError &&
          error.status === 400
        ) {
          if (named) this.sendsSubagent = false;
          else if (counted) this.sendsLimit = false;
          else if (placed) this.sendsFolder = false;
          else this.offersTimedPark = false;
          continue;
        }
        // Only a request the gateway answered as refused wrote no request row.
        if (
          !(
            error instanceof WorkerGatewayRequestError &&
            error.code !== null &&
            error.status < 500 &&
            !error.retryable
          )
        ) {
          on.mayHaveLanded();
        }
        if (!isRetryable(error)) {
          // A refused call left no row, or found one already settled.
          const told =
            error instanceof WorkerGatewayRequestError
              ? toldByServer(error)
              : undefined;
          this.close(requestId, {
            kind: "cancelled",
            reason: "refused",
            message: `Werft's server did not take its request for an approval${serverWords(error)}`,
            ...(told === undefined ? {} : { error: told }),
          });
          this.settlements.delete(requestId);
          return;
        }
      }
      await sleep(backoff);
      backoff = Math.min(backoff * 2, MAX_REGISTER_BACKOFF_MS);
    }
  }

  private async pollLoop(force: boolean): Promise<void> {
    const sleep = this.options.sleep ?? ((ms: number) => Bun.sleep(ms));
    const interval = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    let once = force;
    while (
      !this.stopped &&
      (once ||
        this.again ||
        this.watching ||
        this.pending.size > 0 ||
        this.settlements.size > 0 ||
        this.deliveries.size > 0 ||
        this.attachResults.size > 0)
    ) {
      once = false;
      this.again = false;
      const round = ++this.roundsStarted;
      // The rest waits for the next poll, which comes at once while any is
      // left.
      let sent = false;
      const carried = [...this.settlements].slice(0, PENDING_SETTLEMENTS_MAX);
      const batch = carried.map(([request_id, settled]) => ({
        request_id,
        ...settled,
      }));
      const delivered = [...this.deliveries]
        .slice(0, PENDING_SETTLEMENTS_MAX)
        .map(([request_id, outcome]) => ({ request_id, outcome }));
      const attached = [...this.attachResults.values()].slice(
        0,
        PENDING_SETTLEMENTS_MAX,
      );
      const declined = this.stopDeclined;
      try {
        const response = await this.options.gateway.pendingControl({
          ...this.options.scope(),
          capabilities: WORKER_CAPABILITIES,
          answers_after: this.answersAfter,
          ...(batch.length > 0 ? { settled: batch } : {}),
          ...(delivered.length > 0 ? { delivered } : {}),
          ...(attached.length > 0 ? { attached } : {}),
          ...(declined === undefined
            ? {}
            : { boundary_stop_declined: declined }),
        });
        if (this.stopDeclined === declined) this.stopDeclined = undefined;
        this.forget(carried);
        this.forgetDelivered(delivered);
        this.forgetAttached(attached);
        sent = true;
        if (response.attachments !== undefined) {
          const orders = response.attachments.filter(
            (order) => !this.attachResults.has(order.receipt_id),
          );
          if (orders.length > 0) this.options.onAttachments?.(orders);
        }
        // Answers first: one that came with a park is applied, and the park
        // then judged on what is left waiting.
        let answered = false;
        const answers = [...response.answers].sort(
          (a, b) => a.sequence - b.sequence,
        );
        for (const {
          sequence,
          answer,
          input_hash,
          answer_surface,
          files,
        } of answers) {
          if (sequence <= this.answersAfter) continue;
          this.answersAfter = sequence;
          if (this.apply(answer, input_hash, answer_surface, files))
            answered = true;
        }
        for (const { request_id, message } of response.cancelled ?? []) {
          if (this.cancelled(request_id, message)) answered = true;
        }
        this.options.onPolled?.(response.control);
        if (response.control !== null) {
          this.options.onControl?.(response.control, { answered });
        }
      } catch (error) {
        if (isOwnershipLost(error)) {
          // Nothing this attempt says will be accepted any more, and the
          // gateway settles what it handed out when the execution is gone.
          this.options.onOwnershipLost?.(error);
          this.cancelAll("shutdown", "This worker no longer owns the session");
          this.settlements.clear();
          this.stop();
          return;
        }
        // Resending would be refused the same way; the answers themselves
        // stay waiting for their own expiry.
        if (!isRetryable(error)) {
          this.forget(carried);
          this.forgetDelivered(delivered);
          this.forgetAttached(attached);
          if (this.stopDeclined === declined) this.stopDeclined = undefined;
        }
      }
      this.roundWaiters = this.roundWaiters.filter((waiter) => {
        if (waiter.round > round) return true;
        waiter.resolve();
        return false;
      });
      const backlog =
        sent &&
        (batch.length === PENDING_SETTLEMENTS_MAX ||
          delivered.length === PENDING_SETTLEMENTS_MAX);
      if (
        !backlog &&
        (this.watching ||
          this.pending.size > 0 ||
          this.settlements.size > 0 ||
          this.deliveries.size > 0 ||
          this.attachResults.size > 0) &&
        !this.again
      ) {
        await Promise.race([
          sleep(interval),
          new Promise<void>((resolve) => {
            this.wakeSleep = resolve;
          }),
        ]);
        this.wakeSleep = undefined;
      }
    }
  }

  private forget(carried: [string, Settled][]): void {
    for (const [requestId, settled] of carried) {
      if (this.settlements.get(requestId) === settled) {
        this.settlements.delete(requestId);
      }
    }
  }

  private forgetAttached(batch: RepositoryAttachResult[]): void {
    for (const item of batch) {
      if (this.attachResults.get(item.receipt_id) === item) {
        this.attachResults.delete(item.receipt_id);
      }
    }
  }

  private forgetDelivered(batch: ParkedDelivery[]): void {
    for (const item of batch) {
      if (this.deliveries.get(item.request_id) === item.outcome) {
        this.deliveries.delete(item.request_id);
      }
    }
  }

  /**
   * The gateway cancelled the request while the turn runs on: its callback is
   * denied and the row settled. One handed to a park is the resumed turn's.
   * True when a callback was waiting on it.
   */
  private cancelled(requestId: string, message: string): boolean {
    if (this.parked.has(requestId)) return false;
    if (this.pending.has(requestId)) {
      this.close(requestId, { kind: "cancelled", reason: "refused", message });
      return true;
    }
    if (this.unsettled(requestId)) this.settlements.set(requestId, CANCELLED);
    return false;
  }

  /** True when the answer reached its callback as one. */
  private apply(
    answer: PostSessionAnswerRequest,
    inputHash: string,
    surface?: SurfaceKind,
    files?: readonly TurnFile[],
  ): boolean {
    if (this.parked.has(answer.request_id)) return false;
    const entry = this.pending.get(answer.request_id);
    if (entry === undefined) {
      // Its callback is already gone: say so, or the receipt would wait on
      // a request nobody holds.
      if (this.unsettled(answer.request_id)) {
        this.settlements.set(answer.request_id, CANCELLED);
      }
      return false;
    }
    if (entry.inputHash !== inputHash) {
      this.close(answer.request_id, {
        kind: "cancelled",
        reason: "refused",
        message: "The answer was given for different tool arguments",
      });
      return true;
    }
    if (entry.kind !== answer.kind) {
      this.close(answer.request_id, {
        kind: "cancelled",
        reason: "refused",
        message: `A ${answer.kind} answer cannot settle a ${entry.kind} request`,
      });
      return true;
    }
    if (answer.kind === "permission") {
      // Held only once the run took the answer: one it never saw allows
      // nothing after it either.
      const held =
        answer.decision === "allow" &&
        answer.remember === "session" &&
        entry.rememberOffer.length > 0
          ? () =>
              this.options.onSessionAllow?.({
                requestId: answer.request_id,
                rules: entry.rememberOffer,
              })
          : undefined;
      this.close(
        answer.request_id,
        answer.decision === "allow"
          ? {
              kind: "selected",
              optionKind: "allow_once",
              ...(answer.choice === undefined ? {} : { choice: answer.choice }),
              ...(answer.reason === undefined
                ? {}
                : { message: answer.reason }),
            }
          : {
              kind: "selected",
              optionKind: "reject_once",
              ...(answer.reason === undefined
                ? {}
                : { message: answer.reason }),
            },
        surface,
        held,
      );
      return true;
    }
    const invalid = questionAnswerMismatch(entry.questions, answer.answers);
    if (invalid !== null) {
      // The gateway refuses these already; acting on one that slipped through
      // would let the engine act on something nobody chose.
      this.close(answer.request_id, {
        kind: "cancelled",
        reason: "refused",
        message: invalid,
      });
      return true;
    }
    this.close(
      answer.request_id,
      {
        kind: "answered",
        // Before Werft's own line on the files that came with them.
        answers: answer.answers.map((item) =>
          item.free_text === undefined
            ? item
            : { ...item, free_text: quotedText(item.free_text) },
        ),
      },
      surface,
      undefined,
      files,
    );
    return true;
  }
}
