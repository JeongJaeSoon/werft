import {
  BOUNDARY_STOP_TURN_REASONS,
  type BoundaryStopReason,
  type ControlIntent,
  TURN_RAN_LONG_REASON,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import type { ParkReadiness } from "@werft-ai/runtime-core";
import { CHECKPOINT_UNAVAILABLE } from "./park-readiness.ts";
import type { Settlement } from "./worker-host-types.ts";

/**
 * The worker's own reason to stop a turn before its next tool: the turn ran
 * the turn time its worker was started with. No platform asked, so it is on
 * no wire and in no column.
 */
export const LONG_RUN_STOP_REASON = "long_run";

/**
 * The worker's own reason to stop a turn before its next tool: the worker
 * was told to stop (a termination signal), and a turn stopped there goes on
 * in another worker from its checkpoint rather than being given up when the
 * drain's time is spent. Like a long run, on no wire and in no column.
 */
export const DRAIN_STOP_REASON = "drain";

/** Why a turn stops before its next tool: the platform's asks, or the worker's own. */
export type TurnBoundaryStopReason =
  | BoundaryStopReason
  | typeof LONG_RUN_STOP_REASON
  | typeof DRAIN_STOP_REASON;

/**
 * The worker's own asks, which no gateway handed out and none is told of:
 * how a turn cut for each ends, and what is logged while one cannot stop it.
 */
const OWN_STOPS = {
  [LONG_RUN_STOP_REASON]: {
    terminalReason: TURN_RAN_LONG_REASON,
    waitsEvent: "worker.turn.long_run_waits",
  },
  [DRAIN_STOP_REASON]: {
    terminalReason: TURN_WORKER_DRAINED_REASON,
    waitsEvent: "worker.turn.drain_stop_waits",
  },
} as const;

export function isOwnStop(
  reason: TurnBoundaryStopReason,
): reason is keyof typeof OWN_STOPS {
  return Object.hasOwn(OWN_STOPS, reason);
}

/** The terminal reason a turn cut for `reason` ends with. */
export function stoppedTurnReason(reason: TurnBoundaryStopReason): string {
  return isOwnStop(reason)
    ? OWN_STOPS[reason].terminalReason
    : BOUNDARY_STOP_TURN_REASONS[reason];
}

/**
 * How a turn that was asked to stop ends at its boundary; undefined unless
 * that cut is what ended it. A drain's cut the engine gave no end for counts
 * as one with nothing saved: finalized as unknown, its turn would wait for a
 * person rather than end with its worker.
 */
export function boundaryEnd(
  ask: BoundaryStopAsk | undefined,
  reported: Settlement,
): Settlement | undefined {
  if (ask?.cut !== true) return undefined;
  const unended =
    ask.reason === DRAIN_STOP_REASON &&
    reported.reason === "interrupt_unanswered";
  if (reported.status !== "interrupted" && !unended) return undefined;
  return {
    ...reported,
    status: "interrupted",
    reason: stoppedTurnReason(ask.reason),
  };
}

/**
 * A stop asked of the running turn, by the platform or by its own worker
 * once the turn ran long: it ends before its next tool, where the model's
 * request is finished and nothing it started runs, so a checkpoint covers it
 * and a turn queued by the finalize carries it on.
 */
export type BoundaryStopAsk = {
  reason: TurnBoundaryStopReason;
  /** The interrupt that stops the turn was sent: no later tool is admitted. */
  cut?: true;
  /** The worker said it will not stop this turn; repeats of the ask are ignored. */
  declined?: true;
  /** Why the worker's own ask last could not stop the turn, logged once each. */
  waits?: string;
};

/**
 * The ask that stands once one for `reason` comes to a turn whose ask is
 * `standing`. The platform's ask outranks the worker's own, since it frees a
 * slot as well: it takes the place of an own ask that has not cut the turn,
 * and an own ask takes the place only of one the worker declined. A drain
 * outranks every ask that has not cut the turn, declined ones included: the
 * worker is leaving either way. A turn already cut keeps the ask it was cut
 * for.
 */
export function askOver(
  standing: BoundaryStopAsk | undefined,
  reason: TurnBoundaryStopReason,
): BoundaryStopAsk {
  if (standing === undefined) return { reason };
  if (standing.cut === true || standing.reason === DRAIN_STOP_REASON) {
    return standing;
  }
  if (reason === DRAIN_STOP_REASON) return { reason };
  const own = reason === LONG_RUN_STOP_REASON;
  const gives = own
    ? standing.declined === true
    : standing.reason === LONG_RUN_STOP_REASON;
  return gives ? { reason } : standing;
}

/**
 * The ask as a poll leaves it. One the gateway no longer hands out was
 * withdrawn or gave way to another control, and is dropped unless the turn
 * was already cut for it; a declined one stays, so its repeats are ignored.
 * The worker's own was never the gateway's to hand out, and stays.
 */
export function askAfterPoll(
  ask: BoundaryStopAsk | undefined,
  control: ControlIntent | null,
  turnId: string,
): BoundaryStopAsk | undefined {
  if (
    ask === undefined ||
    ask.cut === true ||
    ask.declined === true ||
    isOwnStop(ask.reason)
  ) {
    return ask;
  }
  return control?.kind === "boundary_stop" && control.target_turn_id === turnId
    ? ask
    : undefined;
}

export type BoundaryVerdict =
  /** Not here: the call goes ahead, and the next one is judged again. */
  | { kind: "admit" }
  /** Not this turn: waiting for a later tool would change nothing. */
  | { kind: "decline"; why: string }
  | { kind: "cut"; resume: string };

/**
 * What a tool about to be admitted means for the ask, judged in one step
 * with nothing awaited. A tool call still running (a subagent's parent, a
 * call made in parallel) or a person's answer awaited passes on its own, so
 * the call is admitted and the next one judged. Tasks left in the
 * background and a transcript no checkpoint can hold do not.
 */
export function boundaryVerdict(facts: {
  /** The turn has ended, or something else is already ending it. */
  ending: boolean;
  /** Calls of the turn that wait on a person's answer. */
  waitingOnPerson: number;
  readiness: ParkReadiness;
}): BoundaryVerdict {
  if (facts.ending) return { kind: "admit" };
  const { readiness } = facts;
  if (readiness.ok) {
    return facts.waitingOnPerson > 0
      ? { kind: "admit" }
      : { kind: "cut", resume: readiness.resume };
  }
  switch (readiness.reason) {
    case "tool_executing":
      return readiness.background === true
        ? { kind: "decline", why: "A background task is still running" }
        : { kind: "admit" };
    case "checkpoint_unavailable":
      return { kind: "decline", why: CHECKPOINT_UNAVAILABLE };
    default:
      return {
        kind: "decline",
        why: "The runtime cannot stop a turn before a tool",
      };
  }
}

export type BoundaryGateHost = {
  /**
   * An ask for `reason` comes to the open turn (`askOver`), to be judged
   * before its next tool. A runtime with no gate a host can hold has no
   * place to stop at.
   */
  stand(reason: TurnBoundaryStopReason): void;
  /** The open turn's ask, while it stands; undefined once dropped or declined. */
  ask(): BoundaryStopAsk | undefined;
  verdict(): BoundaryVerdict;
  /** What only an await can tell: why no checkpoint would cover the turn. */
  uncovered(resume: string, ask: BoundaryStopAsk): Promise<string | undefined>;
  /** One poll now, so an ask withdrawn since the last one is dropped. */
  refresh(): Promise<void>;
  decline(why: string): void;
  /** Interrupts the turn, once; settles when the turn has. */
  cut(): Promise<void>;
};

/** What the gate reads and sets of the turn it may stop. */
export type BoundaryTurn = {
  turnId: string;
  closed: boolean;
  interrupting: boolean;
  timedOut: boolean;
  limit?: unknown;
  askingForStop?: boolean;
  boundaryStop?: BoundaryStopAsk | undefined;
  settled: Promise<unknown>;
};

/** The gate over the worker's current turn. */
export function boundaryGateOf<T extends BoundaryTurn>(deps: {
  logger: { info(event: string, fields: Record<string, unknown>): void };
  turn(): T | undefined;
  /** Holds the run's next tool for the gate; throws when it has no gate. */
  guard(): void;
  /** The worker itself is on its way out, other than by the stop asked for `reason`. */
  stopping(reason: TurnBoundaryStopReason): boolean;
  waitingOnPerson(): number;
  readiness(): ParkReadiness;
  uncovered(resume: string, ask: BoundaryStopAsk): Promise<string | undefined>;
  refresh(): Promise<void>;
  /** Tells the gateway, on a poll that lands. */
  declined(turn: T): void;
  /** Sends the interrupt that ends the turn. */
  interrupt(turn: T): void;
}): BoundaryGateHost {
  // A cut ask stands past the turn's close: no tool is admitted after it.
  const asked = () => {
    const turn = deps.turn();
    const ask = turn?.boundaryStop;
    if (turn === undefined || ask === undefined || ask.declined === true) {
      return undefined;
    }
    return ask.cut === true || !turn.closed ? { turn, ask } : undefined;
  };
  const decline = (why: string) => {
    const now = asked();
    if (now === undefined || now.ask.cut === true) return;
    // The worker's own ask is judged again before every later tool: what
    // holds the stop back (a background task) may be gone by then, and no
    // gateway asked, so none is told.
    if (isOwnStop(now.ask.reason)) {
      if (now.ask.waits === why) return;
      now.ask.waits = why;
      deps.logger.info(OWN_STOPS[now.ask.reason].waitsEvent, {
        turn_id: now.turn.turnId,
        reason: why,
      });
      return;
    }
    now.ask.declined = true;
    deps.logger.info("worker.boundary_stop.declined", {
      turn_id: now.turn.turnId,
      reason: why,
    });
    deps.declined(now.turn);
  };
  return {
    stand: (reason) => {
      const turn = deps.turn();
      if (turn === undefined || turn.closed) return;
      const standing = turn.boundaryStop;
      turn.boundaryStop = askOver(standing, reason);
      if (turn.boundaryStop !== standing) {
        deps.logger.info("worker.boundary_stop.asked", {
          turn_id: turn.turnId,
          reason,
        });
      }
      try {
        deps.guard();
      } catch {
        decline("The runtime has no gate to stop at");
      }
    },
    ask: () => asked()?.ask,
    verdict: () => {
      const now = asked();
      return boundaryVerdict({
        ending:
          now === undefined ||
          now.turn.closed ||
          now.turn.interrupting ||
          now.turn.timedOut ||
          now.turn.limit !== undefined ||
          now.turn.askingForStop === true ||
          deps.stopping(now.ask.reason),
        waitingOnPerson: deps.waitingOnPerson(),
        readiness: deps.readiness(),
      });
    },
    uncovered: deps.uncovered,
    refresh: deps.refresh,
    decline,
    cut: async () => {
      const now = asked();
      if (now === undefined) return;
      if (now.ask.cut !== true) {
        now.ask.cut = true;
        deps.logger.info("worker.turn.stopping_at_boundary", {
          turn_id: now.turn.turnId,
          reason: now.ask.reason,
        });
        deps.interrupt(now.turn);
      }
      await now.turn.settled;
    },
  };
}

/**
 * Runs before a tool is admitted. Returns to admit the call; throws once the
 * turn was cut, so the call never runs. The open model request is finished
 * by then: the engine asks for a tool only after the model's answer.
 */
export async function atToolBoundary(host: BoundaryGateHost): Promise<void> {
  const refuse = async (): Promise<never> => {
    await host.cut();
    throw new Error("The turn stopped before this tool");
  };
  // Judged twice: the second time in one step with nothing awaited, so the
  // cut finds what the verdict found, and a call made in parallel with the
  // one that cut is refused with it.
  for (const judgedBefore of [false, true]) {
    const ask = host.ask();
    if (ask === undefined) return;
    if (ask.cut === true) return refuse();
    const verdict = host.verdict();
    if (verdict.kind === "admit") return;
    if (verdict.kind === "decline") return host.decline(verdict.why);
    if (judgedBefore) return refuse();
    const uncovered = await host.uncovered(verdict.resume, ask);
    if (uncovered !== undefined) return host.decline(uncovered);
    await host.refresh();
  }
}
