import {
  type NextInputResponse,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  type WakeupDropReason,
} from "@werft-ai/contracts";
import {
  type AgentRun,
  pendingWakeupsOf,
  type RuntimeEvent,
} from "@werft-ai/runtime-core";
import type { WorkerTimeouts } from "./config.ts";
import type { EventPublisher } from "./event-publisher.ts";
import {
  OUTSIDE_TURN_CHECKPOINT,
  type Settlement,
  type Stop,
} from "./worker-host-types.ts";

/**
 * How many answers a wakeup woke, in a row with no person's turn between,
 * may come back the same before an idle worker stops staying on for the
 * next: the number a conversation's chain of woken turns waits for a person
 * at (`WOKEN_TURN_REARM`).
 */
export const WOKEN_ANSWER_SAME_TIMES = 3;

type Notice = "wakeup_set" | "wakeup_fired" | "wakeup_dropped";

/**
 * What the session's stream is told of the wakeups the engine sets for
 * itself (`AgentRun.pendingWakeups`): one that was set, one that fired, and
 * one that went without firing, each once. A wakeup lives in the engine
 * process only, so it is lost when the attempt ends.
 */
export class WakeupNotices {
  /** The pending times as the last event found them. */
  private seen: readonly number[] = [];
  private readonly told = new Set<number>();
  /** The last settled turn was stopped, so the egress refuses the calls after it. */
  private afterStop = false;
  private parked = false;
  /** What the answer a wakeup woke has said so far, while it runs. */
  private answer: string[] | undefined;
  /** Each woken answer since the last person's turn, as it read. */
  private readonly answers: string[] = [];
  /** A wakeup that went unrun while this engine lives on, not yet told to it. */
  private unsaid: number | undefined;

  constructor(
    private readonly publisher: () => EventPublisher | undefined,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * Read at each runtime event, before it is published: a wakeup that fired
   * is told ahead of the answer it woke. One that went before its time (the
   * engine stopped it or set another) fired nothing and is not told.
   */
  observe(run: AgentRun, event: RuntimeEvent, turnOpen: boolean): void {
    if (turnOpen) {
      this.answer = undefined;
      this.answers.length = 0;
    }
    const times = pendingWakeupsOf(run);
    const now = this.clock().getTime();
    for (const at of this.seen) {
      if (times.includes(at) || turnOpen || at > now) continue;
      if (this.told.has(at)) continue;
      this.told.add(at);
      // Its answer's calls are refused (`egressTurnStopped`): it fires to no end.
      if (this.afterStop) {
        this.notice("wakeup_dropped", at, "turn_stopped");
        this.unsaid = at;
      } else {
        this.notice("wakeup_fired", at);
        this.answer = [];
      }
    }
    for (const at of times) {
      if (!this.seen.includes(at)) this.notice("wakeup_set", at);
    }
    this.seen = [...times];
    if (!turnOpen) this.hear(event);
  }

  /** Gathers what a woken answer says on the main thread, until it ends. */
  private hear(event: RuntimeEvent): void {
    if (this.answer === undefined) return;
    if (event.type === "turn.ended") {
      this.answers.push(JSON.stringify(this.answer));
      if (this.answers.length > WOKEN_ANSWER_SAME_TIMES) this.answers.shift();
      this.answer = undefined;
      return;
    }
    if (event.type !== "public" || event.event.event !== "assistant") return;
    const { parent_tool_use_id, text, tool_call } = event.event.data;
    if (parent_tool_use_id != null) return;
    if (text !== undefined) this.answer.push(text);
    if (tool_call !== undefined) this.answer.push(`tool:${tool_call.name}`);
  }

  /** The last woken answers came back the same, with no person between. */
  private repeating(): boolean {
    return (
      this.answers.length === WOKEN_ANSWER_SAME_TIMES &&
      this.answers.every((answer) => answer === this.answers[0])
    );
  }

  /**
   * Whether a worker `idleFor` with no input has idled out: past its idle
   * time, and no pending wakeup holds it on. A wakeup would go with the
   * engine, so it holds until its time, and one poll past it for the engine
   * to begin the answer. A person waiting for the slot does not wait for it
   * (`stop_background`), nor does a worker told to go without what it cannot
   * save (`leave_unsaved`), nor does a run of woken answers that keep coming
   * back the same: that ends as idle, not refused. A wait of the session's
   * holds it too, until `hold_until` and no longer than idle background work
   * would, whatever date the gateway sends.
   */
  idledOut(
    run: AgentRun,
    idleFor: number,
    timeouts: Pick<WorkerTimeouts, "idleTimeoutMs" | "nextInputWaitMs">,
    next: Pick<
      NextInputResponse,
      "hold_until" | "leave_unsaved" | "stop_background"
    > = {},
  ): boolean {
    if (next.stop_background === true || next.leave_unsaved === true) {
      return true;
    }
    if (idleFor < timeouts.idleTimeoutMs) return false;
    if (this.repeating()) return true;
    const now = this.clock().getTime();
    const { idleBackgroundGraceMs } = OUTSIDE_TURN_CHECKPOINT;
    if (
      next.hold_until !== undefined &&
      Date.parse(next.hold_until) > now &&
      idleFor < timeouts.idleTimeoutMs + idleBackgroundGraceMs
    ) {
      return false;
    }
    return !pendingWakeupsOf(run).some(
      (at) => at + timeouts.nextInputWaitMs > now,
    );
  }

  /**
   * The stop for a poll that hands this attempt no more input, with the
   * wakeups still pending told dropped for it; none while input may come.
   */
  outOfInput(
    run: AgentRun,
    next: Pick<NextInputResponse, "reason" | "draining">,
  ): Stop | undefined {
    if (next.reason === "BUDGET_EXCEEDED") {
      this.drop(run, "budget");
      return {
        kind: "idle",
        reason:
          "The session has spent its cost or token budget (BUDGET_EXCEEDED)",
        cause: "budget_exceeded",
      };
    }
    if (next.draining !== true) return undefined;
    this.drop(run, "drained");
    return {
      kind: "idle",
      reason: "The gateway hands this attempt no more input",
      cause: "drain_requested",
    };
  }

  /** Tells each wakeup still pending, once, that it will not fire. */
  drop(run: AgentRun, reason: WakeupDropReason): void {
    for (const at of pendingWakeupsOf(run)) {
      if (this.told.has(at)) continue;
      this.told.add(at);
      this.notice("wakeup_dropped", at, reason);
    }
  }

  /**
   * A pause releases the engine, and nothing the attempt writes once it has
   * lands: what it drops is told before the release is asked for. When the
   * pause is withdrawn instead, the same engine carries on and its wakeup
   * is told set again.
   */
  async pausing<T>(run: AgentRun, release: () => Promise<T>): Promise<T> {
    const pending = pendingWakeupsOf(run).filter((at) => !this.told.has(at));
    this.drop(run, "paused");
    const released = await release();
    if (released === "withdrawn") {
      for (const at of pending) {
        if (!pendingWakeupsOf(run).includes(at)) continue;
        this.told.delete(at);
        this.notice("wakeup_set", at);
      }
    }
    return released;
  }

  /**
   * At the attempt's end, what its stop does to the wakeups still pending.
   * A lost lease writes nothing, a reader tells it from the attempt having
   * ended; a pause has told them already (`pausing`).
   */
  ended(run: AgentRun | undefined, stop: Stop | undefined): void {
    if (run === undefined) return;
    if (stop?.kind === "idle") {
      this.drop(run, this.repeating() ? "repeated" : "idle_exit");
    } else if (stop?.kind === "drain") {
      this.drop(run, this.parked ? "parked" : "drained");
    } else if (stop?.kind === "failed") {
      this.drop(run, "failed");
    }
  }

  /**
   * Read from each turn's final settlement, as the egress reads the turn an
   * attempt was handed last: interrupted, or failed by an emergency stop.
   */
  settled(settlement: Settlement): void {
    this.parked = settlement.reason === TURN_INPUT_WAIT_PARKED_REASON;
    this.afterStop =
      settlement.status === "interrupted" ||
      (settlement.status === "failed" &&
        settlement.reason === TURN_EMERGENCY_STOPPED_REASON);
  }

  /**
   * Said to the engine ahead of the next input: the wakeup it set did not
   * run, so it does not take the input for what it woke to.
   */
  droppedLine(): string | undefined {
    if (this.unsaid === undefined) return undefined;
    return `The wakeup you set for ${new Date(this.unsaid).toISOString()} did not run: the turn before it was stopped. Set it again if you still need it.`;
  }

  /** The input that carried `droppedLine` reached the engine. */
  lineSent(): void {
    this.unsaid = undefined;
  }

  private notice(subtype: Notice, at: number, reason?: WakeupDropReason): void {
    this.publisher()?.publish(
      [
        {
          id: `${subtype}:${at}`,
          event: "system",
          data: {
            type: "system",
            subtype,
            ...(reason === undefined ? {} : { reason }),
            at: new Date(at).toISOString(),
          },
        },
      ],
      null,
    );
  }
}
