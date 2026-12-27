import type {
  ClaimTelemetry,
  NextInputResponse,
  SessionEventPayload,
} from "@werft-ai/contracts";
import {
  ERROR_DEFINITIONS,
  isErrorCode,
  retryableOf,
} from "@werft-ai/contracts/errors";
import {
  conversationTurnTraceId,
  formatTraceparent,
  parseTraceparent,
  SPAN_ATTRIBUTES,
  SPAN_NAMES,
  type Span,
  type SpanContext,
  type Tracer,
  turnTraceId,
} from "@werft-ai/observability";
import type { RuntimeEvent } from "@werft-ai/runtime-core";

import type { PendingDecided } from "../pending-requests.ts";
import {
  type ContentMasker,
  type ContentPolicy,
  setContentAttribute,
} from "./content.ts";

export interface TurnSpans {
  traceparent(): string | undefined;
  onEvent(event: RuntimeEvent): void;
  decided(decided: PendingDecided): void;
  granted(localId: string): void;
  beginCheckpoint(): CheckpointSpan;
  end(outcome: TurnOutcomeSeen): void;
}

interface TurnOutcomeSeen {
  status: string;
  reason: string | null;
  /** The error table's code the failed turn was stored with. */
  errorCode?: string | undefined;
  usage: unknown;
}

export interface CheckpointSpan {
  fail(reason: string): void;
  end(): void;
}

const NO_CHECKPOINT: CheckpointSpan = { fail() {}, end() {} };

export const NO_TURN_SPANS: TurnSpans = {
  traceparent: () => undefined,
  onEvent() {},
  decided() {},
  granted() {},
  beginCheckpoint: () => NO_CHECKPOINT,
  end() {},
};

/**
 * What the host holds: a throw inside telemetry never reaches the turn loop,
 * an answer on its way to the engine, or the release that follows.
 */
function guarded(turn: TurnSpans): TurnSpans {
  return {
    traceparent() {
      try {
        return turn.traceparent();
      } catch {
        return undefined;
      }
    },
    onEvent(event) {
      try {
        turn.onEvent(event);
      } catch {}
    },
    decided(decided) {
      try {
        turn.decided(decided);
      } catch {}
    },
    granted(localId) {
      try {
        turn.granted(localId);
      } catch {}
    },
    beginCheckpoint() {
      try {
        const span = turn.beginCheckpoint();
        return {
          fail(reason) {
            try {
              span.fail(reason);
            } catch {}
          },
          end() {
            try {
              span.end();
            } catch {}
          },
        };
      } catch {
        return NO_CHECKPOINT;
      }
    },
    end(outcome) {
      try {
        turn.end(outcome);
      } catch {}
    },
  };
}

export interface AttemptScope {
  readonly sessionId: string;
  readonly attemptId: string;
}

export interface TurnStart {
  readonly turnId: string;
  readonly message: string;
  readonly traceContext?: string | undefined;
  readonly checkpointRevision?: number | null | undefined;
  /**
   * Epoch milliseconds, both stamped by the database's clock: when the input
   * was queued and when it was first handed out. Absent from an older control
   * host and on a redelivery; then no queue wait is drawn and the turn starts
   * when this worker begins it.
   */
  readonly queued?: { readonly at: number; readonly until: number };
}

/** What `beginTurn` takes, as the turn's input and its claim tell it. */
export const turnStart = (
  input: NonNullable<NextInputResponse["input"]>,
  telemetry: Extract<ClaimTelemetry, { enabled: true }>,
  checkpointRevision: number | null,
): [TurnStart, ContentPolicy] => [
  {
    turnId: input.turn_id,
    message: input.message,
    traceContext: input.trace_context,
    checkpointRevision,
    ...(input.queued_at === undefined
      ? {}
      : {
          queued: {
            at: Date.parse(input.queued_at),
            until: Date.parse(input.delivery_started_at),
          },
        }),
  },
  {
    mode: input.content_mode ?? telemetry.content_mode,
    maxBytes: telemetry.content_max_bytes,
  },
];

interface TurnSpanOptions {
  readonly tracer: Tracer;
  readonly masker: ContentMasker;
  readonly now?: () => number;
  readonly dropped?: () => number;
  /**
   * Adds the engine-neutral fields (`text`, `tool_call`, `tool_result`) to an
   * event as the adapter wrote it; the control plane adds them only when it
   * stores the event, after the worker has sent it.
   */
  readonly neutralize?: (event: SessionEventPayload) => SessionEventPayload;
}

export interface SpanEmitterOptions extends TurnSpanOptions {
  readonly scope: AttemptScope;
}

/**
 * The spans of one conversation turn, all in the turn's own trace. They name
 * no turn, agent or conversation: the ingest listener stamps those from the
 * turn's row.
 */
export function conversationTurnSpans(
  options: TurnSpanOptions,
  turnId: string,
  policy: ContentPolicy,
): TurnSpans {
  const now = options.now ?? Date.now;
  const root = options.tracer.startSpan(SPAN_NAMES.turn, {
    parent: "root",
    traceId: conversationTurnTraceId(turnId),
    startTime: now(),
  });
  return guarded(new ActiveTurn(options, {}, root, policy, now));
}

/**
 * From when the scheduler reserved the launch to when the database took this
 * worker's claim: epoch milliseconds, both on the database clock. The claim
 * response's way back to this host is not in it.
 */
export interface Launch {
  readonly start: number;
  readonly end: number;
  readonly executionId: string;
}

export class SpanEmitter {
  private previousTurn: SpanContext | undefined;
  private engineStart: { start: number; end: number } | undefined;
  private launch: Launch | undefined;

  constructor(private readonly options: SpanEmitterOptions) {}

  noteEngineStart(start: number, end: number): void {
    this.engineStart = { start, end };
  }

  /** Drawn under the next turn only: the launch happened once. */
  noteLaunch(launch: Launch): void {
    this.launch = launch;
  }

  beginTurn(start: TurnStart, policy: ContentPolicy): TurnSpans {
    try {
      const turn = this.open(start, policy);
      return turn === NO_TURN_SPANS ? turn : guarded(turn);
    } catch {
      return NO_TURN_SPANS;
    }
  }

  private open(start: TurnStart, policy: ContentPolicy): TurnSpans {
    const turnNumber = Number(start.turnId);
    if (!Number.isInteger(turnNumber) || turnNumber < 1) return NO_TURN_SPANS;
    const now = this.options.now ?? Date.now;
    const traceId = turnTraceId(this.options.scope.sessionId, turnNumber);
    const links: SpanContext[] = [];
    const queued =
      start.traceContext === undefined
        ? undefined
        : parseTraceparent(start.traceContext);
    if (queued !== undefined) links.push(queued);
    if (this.previousTurn !== undefined) links.push(this.previousTurn);
    const wait =
      start.queued !== undefined && start.queued.until >= start.queued.at
        ? start.queued
        : undefined;
    const begun = now();

    // The bar runs from when the person sent the input. Its start is on the
    // database clock, which may run ahead of this host's: never past now.
    const root = this.options.tracer.startSpan(SPAN_NAMES.turn, {
      parent: "root",
      traceId,
      links,
      startTime: wait === undefined ? begun : Math.min(wait.at, begun),
      attributes: {
        "werft.attempt_id": this.options.scope.attemptId,
        "werft.turn_id": turnNumber,
        ...(wait === undefined
          ? {}
          : { [SPAN_ATTRIBUTES.turnQueueWaitMs]: wait.until - wait.at }),
        ...(start.checkpointRevision == null
          ? {}
          : { "werft.checkpoint_revision": start.checkpointRevision }),
      },
    });
    this.previousTurn = root.context;
    const turn = new ActiveTurn(
      this.options,
      { "werft.attempt_id": this.options.scope.attemptId },
      root,
      policy,
      now,
      this.engineStart,
    );
    this.engineStart = undefined;
    if (this.launch !== undefined) turn.workerLaunch(this.launch);
    this.launch = undefined;
    if (start.queued !== undefined) turn.queueWait(start.queued, turnNumber);
    turn.input(start.message);
    return turn;
  }
}

interface Waiting {
  span: Span;
  kind: "permission" | "question";
  toolCallId: string;
}

// The decision a person's answer makes for the tool span, in the audit list's
// words. Calls nobody was asked about carry none: the worker cannot see why
// the engine let them through.
function approvalOutcome(decision: string): {
  decision: "allow" | "deny";
  basis: string;
} {
  switch (decision) {
    case "allow":
      return { decision: "allow", basis: "approval" };
    case "deny":
      return { decision: "deny", basis: "approval_denied" };
    case "expired":
      return { decision: "deny", basis: "approval_expired" };
    default:
      return { decision: "deny", basis: "approval_cancelled" };
  }
}

class ActiveTurn implements TurnSpans {
  private llm: Span | undefined;
  /** The provider's number for the answer `llm` is of. */
  private llmMessage: string | undefined;
  private lastBlockAt: number;
  private readonly tools = new Map<string, Span>();
  private readonly toolInputs = new Map<string, unknown>();
  private readonly toolParents = new Map<string, string>();
  private readonly waits = new Map<string, Waiting>();
  private readonly answer: string[] = [];
  private ended = false;

  constructor(
    private readonly options: TurnSpanOptions,
    /** What every child span carries. */
    private readonly attributes: Readonly<Record<string, string>>,
    private readonly root: Span,
    private readonly policy: ContentPolicy,
    private readonly now: () => number,
    engineStart?: { start: number; end: number } | undefined,
  ) {
    this.lastBlockAt = now();
    if (engineStart !== undefined) {
      this.child(SPAN_NAMES.engineStart, this.root, engineStart.start).end(
        engineStart.end,
      );
    }
  }

  workerLaunch(launch: Launch): void {
    if (!(launch.end >= launch.start)) return;
    const span = this.child(SPAN_NAMES.workerLaunch, this.root, launch.start);
    span.setAttribute("werft.execution_id", launch.executionId);
    span.end(launch.end);
  }

  queueWait(queued: { at: number; until: number }, turnNumber: number): void {
    if (!(queued.until >= queued.at)) return;
    const span = this.child(SPAN_NAMES.queueWait, this.root, queued.at);
    span.setAttribute("werft.turn_id", turnNumber);
    span.end(queued.until);
  }

  input(message: string): void {
    this.content(this.root, "gen_ai.input.messages", [
      { role: "user", content: message },
    ]);
  }

  traceparent(): string {
    return formatTraceparent(this.root.context);
  }

  onEvent(event: RuntimeEvent): void {
    if (this.ended) return;
    switch (event.type) {
      case "public":
        this.onPublic(this.options.neutralize?.(event.event) ?? event.event);
        return;
      case "tool.called":
        this.closeLlm();
        this.startTool(event.toolCallId, event.tool);
        return;
      case "approval.requested": {
        this.closeLlm();
        const { request } = event;
        const parent = this.tools.get(request.toolCallId) ?? this.root;
        const span = this.child(
          request.kind === "permission"
            ? SPAN_NAMES.permissionWait
            : SPAN_NAMES.questionWait,
          parent,
        );
        span.setAttribute(
          "gen_ai.tool.call.id",
          this.options.masker.mask(request.toolCallId),
        );
        this.waits.set(request.localId, {
          span,
          kind: request.kind,
          toolCallId: request.toolCallId,
        });
        return;
      }
      case "approval.resolved": {
        const wait = this.waits.get(event.localId);
        if (wait === undefined) return;
        this.waits.delete(event.localId);
        wait.span.setAttribute("werft.permission_decision", event.outcome);
        wait.span.end(this.now());
        return;
      }
      case "turn.ended":
        this.closeLlm();
        this.usage(this.root, event.turn.usage);
        return;
      default:
        return;
    }
  }

  decided(decided: PendingDecided): void {
    const wait = this.waits.get(decided.localId);
    if (wait === undefined) return;
    this.waits.delete(decided.localId);
    wait.span.setAttribute("werft.pending_request_id", decided.requestId);
    wait.span.setAttribute(
      wait.kind === "permission"
        ? "werft.permission_decision"
        : "werft.question_decision",
      decided.decision,
    );
    if (decided.answerSurface !== undefined) {
      wait.span.setAttribute("werft.answer_surface", decided.answerSurface);
    }
    if (wait.kind === "permission") {
      this.markApproval(wait.toolCallId, decided.decision);
    }
    wait.span.end(this.now());
  }

  private markApproval(toolCallId: string, decision: string): void {
    const tool = this.tools.get(toolCallId);
    if (tool === undefined) return;
    const outcome = approvalOutcome(decision);
    tool.setAttribute("werft.tool.decision", outcome.decision);
    tool.setAttribute("werft.tool.decision_basis", outcome.basis);
  }

  granted(localId: string): void {
    const wait = this.waits.get(localId);
    if (wait === undefined) return;
    this.waits.delete(localId);
    wait.span.setAttribute("werft.permission_decision", "allow");
    wait.span.setAttribute("werft.permission_grant", true);
    this.markApproval(wait.toolCallId, "allow");
    wait.span.end(this.now());
  }

  beginCheckpoint(): CheckpointSpan {
    const span = this.child(SPAN_NAMES.checkpoint, this.root);
    let ended = false;
    return {
      fail: (reason) => span.setError(this.options.masker.mask(reason)),
      end: () => {
        if (ended) return;
        ended = true;
        span.end(this.now());
      },
    };
  }

  end(outcome: TurnOutcomeSeen): void {
    if (this.ended) return;
    this.closeLlm();
    const at = this.now();
    for (const wait of this.waits.values()) wait.span.end(at);
    this.waits.clear();
    for (const tool of this.tools.values()) tool.end(at);
    this.tools.clear();
    this.ended = true;
    this.root.setAttribute("werft.turn.status", outcome.status);
    if (outcome.status === "failed" || outcome.status === "outcome_unknown") {
      this.root.setError(
        this.options.masker.mask(outcome.reason ?? outcome.status),
      );
    }
    if (isErrorCode(outcome.errorCode)) {
      const { errorCode } = outcome;
      this.root.setAttribute("error.type", errorCode);
      this.root.setAttribute(SPAN_ATTRIBUTES.errorCode, errorCode);
      this.root.setAttribute(
        SPAN_ATTRIBUTES.errorCategory,
        ERROR_DEFINITIONS[errorCode].category,
      );
      this.root.setAttribute(
        SPAN_ATTRIBUTES.errorRetryable,
        retryableOf(errorCode),
      );
    }
    if (this.answer.length > 0) {
      this.content(this.root, "gen_ai.output.messages", [
        { role: "assistant", content: this.answer.join("\n") },
      ]);
    }
    this.usage(this.root, outcome.usage);
    const lost = this.options.dropped?.() ?? 0;
    if (lost > 0) this.root.setAttribute("werft.telemetry_dropped", lost);
    this.root.end(at);
  }

  private onPublic(event: { event: string; data: unknown }): void {
    const data = asRecord(event.data) ?? {};
    switch (event.event) {
      case "assistant":
      case "tool_use": {
        const at = this.now();
        const message = asRecord(data.message);
        const id = typeof message?.id === "string" ? message.id : undefined;
        // Another answer's block is another call's: two agents of one turn
        // may be answered at once.
        if (id !== this.llmMessage) this.closeLlm();
        if (this.llm === undefined) {
          this.llm = this.child(
            SPAN_NAMES.llmRequest,
            this.root,
            this.lastBlockAt,
          );
          this.llmMessage = id;
          if (id !== undefined) {
            this.llm.setAttribute(
              SPAN_ATTRIBUTES.messageId,
              this.options.masker.mask(id),
            );
          }
        }
        this.lastBlockAt = at;
        this.usage(this.llm, message?.usage);
        if (event.event === "assistant" && typeof data.text === "string") {
          this.answer.push(data.text);
        }
        const call = asRecord(data.tool_call);
        if (call !== undefined && typeof call.id === "string") {
          this.toolInputs.set(call.id, call.input);
          if (typeof data.parent_tool_use_id === "string") {
            this.toolParents.set(call.id, data.parent_tool_use_id);
          }
        }
        return;
      }
      case "tool_result": {
        this.closeLlm();
        const result = asRecord(data.tool_result);
        const id =
          typeof result?.tool_call_id === "string"
            ? result.tool_call_id
            : typeof data.tool_use_id === "string"
              ? data.tool_use_id
              : undefined;
        const span = id === undefined ? undefined : this.tools.get(id);
        if (id === undefined || span === undefined) return;
        this.tools.delete(id);
        this.content(
          span,
          "gen_ai.tool.call.result",
          result?.text ?? data.content,
        );
        if (result?.is_error === true || data.is_error === true) {
          span.setError("tool reported an error");
        }
        span.end(this.now());
        this.lastBlockAt = this.now();
        return;
      }
      default:
        return;
    }
  }

  private startTool(toolCallId: string, tool: string): void {
    const parent = this.tools.get(this.toolParents.get(toolCallId) ?? "");
    const span = this.child(SPAN_NAMES.tool, parent ?? this.root);
    // Model-chosen strings are masked even where content is off.
    span.setAttribute("gen_ai.tool.name", this.options.masker.mask(tool));
    span.setAttribute(
      "gen_ai.tool.call.id",
      this.options.masker.mask(toolCallId),
    );
    if (this.toolInputs.has(toolCallId)) {
      this.content(
        span,
        "gen_ai.tool.call.arguments",
        this.toolInputs.get(toolCallId),
      );
      this.toolInputs.delete(toolCallId);
    }
    this.tools.set(toolCallId, span);
  }

  private closeLlm(): void {
    if (this.llm === undefined) return;
    this.llm.end(this.lastBlockAt);
    this.llm = undefined;
  }

  private child(name: string, parent: Span, startTime = this.now()): Span {
    return this.options.tracer.startSpan(name, {
      parent: parent.context,
      startTime,
      attributes: this.attributes,
    });
  }

  private content(span: Span, key: string, value: unknown): void {
    setContentAttribute(span, key, value, this.policy, this.options.masker);
  }

  // Anthropic usage: `input_tokens` counts the cached tokens too.
  private usage(span: Span, usage: unknown): void {
    const record = asRecord(usage);
    if (record === undefined) return;
    const number = (key: string) =>
      typeof record[key] === "number" ? (record[key] as number) : undefined;
    const input = number("input_tokens");
    const output = number("output_tokens");
    const cacheRead = number("cache_read_input_tokens");
    const cacheCreation = number("cache_creation_input_tokens");
    if (input !== undefined) {
      span.setAttribute(
        "gen_ai.usage.input_tokens",
        input + (cacheRead ?? 0) + (cacheCreation ?? 0),
      );
    }
    if (output !== undefined)
      span.setAttribute("gen_ai.usage.output_tokens", output);
    if (cacheRead !== undefined) {
      span.setAttribute("gen_ai.usage.cache_read.input_tokens", cacheRead);
    }
    if (cacheCreation !== undefined) {
      span.setAttribute(
        "gen_ai.usage.cache_creation.input_tokens",
        cacheCreation,
      );
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}
