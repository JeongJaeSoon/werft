import {
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  type WakeupDropReason,
} from "@werft-ai/contracts";
import {
  type AgentRun,
  pendingWakeupsOf,
  type RuntimeEvent,
} from "@werft-ai/runtime-core";
import type { EventPublisher } from "./event-publisher.ts";
import type { Settlement, Stop } from "./worker-host-types.ts";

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

  constructor(
    private readonly publisher: () => EventPublisher | undefined,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * Read at each runtime event, before it is published: a wakeup that fired
   * is told ahead of the answer it woke. One that went before its time (the
   * engine stopped it or set another) fired nothing and is not told.
   */
  observe(run: AgentRun, _event: RuntimeEvent, turnOpen: boolean): void {
    const times = pendingWakeupsOf(run);
    const now = this.clock().getTime();
    for (const at of this.seen) {
      if (times.includes(at) || turnOpen || at > now) continue;
      if (this.told.has(at)) continue;
      this.told.add(at);
      // Its answer's calls are refused (`egressTurnStopped`): it fires to no end.
      if (this.afterStop) this.notice("wakeup_dropped", at, "turn_stopped");
      else this.notice("wakeup_fired", at);
    }
    for (const at of times) {
      if (!this.seen.includes(at)) this.notice("wakeup_set", at);
    }
    this.seen = [...times];
  }

  /**
   * Whether an idle worker past its idle time stays on for a pending wakeup,
   * which would otherwise go with the engine: until its time, and one poll
   * past it for the engine to begin the answer. A person waiting for the
   * slot does not wait for it (`stop_background`).
   */
  holdsIdle(run: AgentRun, pollMs: number): boolean {
    const now = this.clock().getTime();
    return pendingWakeupsOf(run).some((at) => at + pollMs > now);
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
   * At the attempt's end, what its stop does to the wakeups still pending.
   * A lost lease writes nothing, and a failure or a pause has no reason of
   * its own: the session shows the attempt ended.
   */
  ended(run: AgentRun | undefined, stop: Stop | undefined): void {
    if (run === undefined) return;
    if (stop?.kind === "idle") {
      this.drop(run, "idle_exit");
    } else if (stop?.kind === "drain") {
      this.drop(run, this.parked ? "parked" : "drained");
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
