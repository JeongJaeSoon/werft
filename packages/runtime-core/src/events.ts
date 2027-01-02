import type { SessionEvent, TurnContextReport } from "@werft-ai/contracts";

import type { ApprovalOutcome, ApprovalRequested } from "./approval.ts";

export type TokenUsage = Readonly<Record<string, unknown>>;

export interface TurnEnded {
  /** The engine did not report a clean success. */
  isError: boolean;
  /**
   * The engine stopped mid-turn, as any abort ends it. Only a host that
   * interrupted the turn can tell it was its interrupt.
   */
  abortedByStop: boolean;
  budgetExceeded: boolean;
  /**
   * Why the turn did not succeed; set whenever it was an error or aborted.
   * `outputBlocked`: the provider's content filter stopped the answer, as it
   * would the same request's again.
   */
  failure?: { reason: string; httpStatus?: number; outputBlocked?: true };
  /** Fills the public result's keys; the host carries it without reading it. */
  engineResult: Readonly<Record<string, unknown>>;
  /**
   * `deltaUsd` is what the engine spent since the last `turn.ended` that
   * reported a cost. `unknown` when this one reported none: what it spent
   * rides on the next that does. `countRestarted` latches once the engine
   * starts its count, and the budget it was given, over within this run.
   */
  cost: { deltaUsd?: number; countRestarted: boolean; unknown: boolean };
  usage?: TokenUsage;
  /** What the model's context held at the end; absent when the turn made no call. */
  context?: TurnContextReport;
  engineSessionId?: string;
  /** The inputs the engine says this turn consumed; empty when it names none. */
  inputs: readonly string[];
  /**
   * It ends an answer the engine began with no input pending (a background
   * task's end, a wakeup): no input a host sent meanwhile is what it answers.
   */
  unprompted?: true;
}

/**
 * The provider refused the turn's call with a 403, which behind the egress
 * proxy may be its check turning away a call of a turn whose stop was
 * accepted before the stop reached the host. Nothing else is read from it.
 */
export function mayBeEgressRefusal(ended: TurnEnded): boolean {
  return (
    ended.isError && !ended.abortedByStop && ended.failure?.httpStatus === 403
  );
}

/**
 * For one engine message the run emits its public events, each
 * `tool.called` right after the public event carrying that call, then its
 * `runtime.warning` or `turn.ended`. A `tool.called`
 * precedes any `approval.requested` for the same `toolCallId`.
 */
export type RuntimeEventBody =
  | {
      type: "public";
      event: SessionEvent;
      /**
       * The host inputs (`AgentInput.uuid`) the engine message behind this
       * event is for, as the engine names them or, when it names none, as
       * the run knows them. Absent when neither says.
       */
      inputs?: readonly string[];
      /**
       * How many values shaped like a credential the run masked out of the
       * engine message behind this event; on its first event alone, and
       * absent when none was.
       */
      maskedSecrets?: number;
    }
  /**
   * Only for an engine message that projects no public event yet names the
   * inputs it is for: the host learns its turn's input was taken up, and
   * publishes nothing.
   */
  | { type: "inputs.named"; inputs: readonly string[] }
  /**
   * A model request began, or a piece of its answer arrived while it still
   * streams. Says only that the model is at work: nothing of it is stored or
   * shown.
   */
  | { type: "model.activity" }
  | { type: "tool.called"; toolCallId: string; tool: string }
  | { type: "tool.admitted"; toolCallId: string }
  | { type: "approval.requested"; request: ApprovalRequested }
  | { type: "approval.resolved"; localId: string; outcome: ApprovalOutcome }
  /**
   * `wakeup_unreadable`: a wakeup the engine set came back with no time the
   * run could read (`detail.tool_call_id`), so `pendingWakeups` leaves it out.
   */
  | {
      type: "runtime.warning";
      kind: "api_retry" | "transcript_mirror_failed" | "wakeup_unreadable";
      detail: Record<string, unknown>;
    }
  | { type: "turn.ended"; turn: TurnEnded };

export type RuntimeEvent = RuntimeEventBody;

/** One handler per event type: a type added later fails the host's type check. */
export type RuntimeEventHandlers = {
  [T in RuntimeEvent["type"]]: (
    event: Extract<RuntimeEvent, { type: T }>,
  ) => void | Promise<void>;
};

/** The handler's promise, when it returned one, for the host to await. */
export function routeRuntimeEvent(
  event: RuntimeEvent,
  handlers: RuntimeEventHandlers,
): Promise<void> | undefined {
  const result = (handlers[event.type] as (event: RuntimeEvent) => unknown)(
    event,
  );
  return result instanceof Promise ? result : undefined;
}
