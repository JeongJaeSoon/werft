import type { ControlAcceptedResponse } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

export type InterruptTurnInput = {
  principal: Principal;
  sessionId: string;
  idempotencyKey: string;
  payloadHash: string;
  targetTurnId: string;
  /** Asked for in the session's thread, which answers there itself. */
  fromThread?: true;
  /** The second half of a restart, which holds nothing. */
  ofRestart?: true;
  /** The second half of taking one message out: the other work goes on. */
  ofMessage?: true;
  /** The turn by itself: the session does not rest, and its other work goes on. */
  alone?: true;
};

export type InterruptTurnResult =
  // `accepted` is still waiting on the worker; a turn already terminal comes
  // back `accepted` too, with a receipt that has already succeeded as a no-op.
  | { outcome: "accepted" | "replayed"; response: ControlAcceptedResponse }
  | { outcome: "conflict" | "not_found" }
  // The caller may not control the session any more, judged under the locks.
  | { outcome: "actor_inactive" | "view_only" }
  // Queued input is not an interrupt target: it has not started, and an
  // interrupt never cancels input.
  | { outcome: "not_started" }
  // Running on the legacy pod lifecycle, whose worker never polls for control.
  | { outcome: "unsupported" }
  // A parked turn whose session's workspace GC has claimed and not yet
  // settled: interrupting it may resume an answered group, so it waits, and
  // nothing is recorded until the same request comes back.
  | { outcome: "workspace_reclaiming" };

/**
 * An interrupt is bound to its target turn and the attempt running it, and it
 * reaches nothing else. It is settled by the transaction that gives that turn
 * its terminal; one of an ended turn with work still running behind it, once
 * none of that runs. Of an ended turn that was cut and goes on by itself, the
 * turn that carries it on is the target: interrupted at work, else cancelled.
 */
export interface TurnInterrupts {
  interruptAtomic(input: InterruptTurnInput): Promise<InterruptTurnResult>;
}
