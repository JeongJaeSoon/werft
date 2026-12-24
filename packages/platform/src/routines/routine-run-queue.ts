import {
  type ThreadWorkChoice,
  threadWorkChoice,
} from "../conversations/index.ts";
import type { SessionLinkRecord } from "../surface/ports/session-link-store.ts";

// A run does not open its work itself: it queues a turn in its thread's line,
// the conversation's one line, behind what a person asked there before it.
// At the front the pass runs it with no model: it opens the thread's task,
// or hands its input to the one open there.

/**
 * How long a run's turn may wait at the front of its thread's line for the
 * pass to run it. Past it the line ends the turn and the people behind it go
 * on; the run queues again at the back while its time allows.
 */
export const ROUTINE_TURN_TAKE_MS = 30_000;

/** What a run's turn decided: a new task, or the thread's open one. */
export type RoutineRunChoice = ThreadWorkChoice;

/** A run's latest try in its thread's line, as the pass reads it. */
export type RoutineRunTry = {
  turnId: string;
  attempt: number;
  /** Its turn: waiting to be run, decided, or ended with no decision. */
  state: "running" | "decided" | "no_decision";
  /** Its row still waits in the line. */
  queued: boolean;
  /** Why it ended with no decision, the turn's word or else the line's. */
  endReason: string | null;
  choice: RoutineRunChoice | null;
  /** When the pass decided it, at the front of its line; null before. */
  decidedAt: number | null;
  /** What came of the choice; null until it is done. */
  effect: string | null;
};

/** A run's try as it is put in the line. */
export type RoutineRunQueueing = {
  runId: string;
  attempt: number;
  routineId: string;
  workspaceId: string;
  agentId: string;
  releaseId: string;
  installationId: string;
  conversationId: string;
  topicId: string;
  /** The run's first input, kept sealed with its row while it waits. */
  message: string;
  /** The routine's instructions `message` was made of. */
  instructions: string;
  now: number;
  /** Past this no try of the run is run: its scheduled time and grace. */
  usableUntil: number;
};

/** A run's turns in its thread's line. */
export type RoutineRunTurns = {
  /** The run's try with the highest attempt; null before its first. */
  latest(runId: string): Promise<RoutineRunTry | null>;
  /**
   * Queues the try once, its turn and its row together; nothing when the
   * routine's instructions are others by now, for the next pass to queue.
   */
  queue(input: RoutineRunQueueing): Promise<void>;
  /**
   * Whether the try's row waits first in its line, with no task or hand-off
   * of a turn before it still to happen.
   */
  atFront(turnId: string): Promise<boolean>;
  /** Decides the waiting try; false when it no longer waits to. */
  decide(turnId: string, choice: RoutineRunChoice): Promise<boolean>;
  /**
   * Turns a try decided to open a task, with nothing come of it yet, into
   * one that hands its input to `sessionId`: another's message took the
   * thread before the run's task opened. False for any other try.
   */
  reroute(turnId: string, sessionId: string): Promise<boolean>;
  /** Notes what came of the decision, and its row leaves the line. */
  settle(
    turnId: string,
    effect: "opened" | "routed" | "refused" | "failed",
  ): Promise<void>;
  /** Ends a try with no decision, its row out of the line too. */
  close(turnId: string, reason: "not_taken" | "stale"): Promise<void>;
};

/** What the pass does next with a run that has no session yet. */
export type RoutineRunNext =
  | { do: "queue"; attempt: number }
  | { do: "run"; turnId: string }
  | { do: "effect"; try: RoutineRunTry & { choice: RoutineRunChoice } }
  | { do: "server_down" }
  | { do: "failed"; reason: string };

const TIMED_OUT = new Set(["not_taken", "stale"]);

/**
 * The step a run with no session takes from its latest try. A decided try
 * goes on to its effect whatever its row became: the effect's own keys make
 * it once. A try the line ended untaken is queued again at the back while
 * `inTime`, and past it the run is the server's down time, not a miss. A
 * try still running after its row left the line is read as that row's end.
 */
export function routineRunNext(
  last: RoutineRunTry | null,
  inTime: boolean,
): RoutineRunNext {
  const again = (attempt: number): RoutineRunNext =>
    inTime ? { do: "queue", attempt } : { do: "server_down" };
  if (last === null) return again(1);
  if (last.state === "decided") {
    if (last.choice === null) return { do: "failed", reason: "no_choice" };
    if (last.effect === "refused" || last.effect === "failed") {
      return { do: "failed", reason: `task_${last.effect}` };
    }
    return { do: "effect", try: { ...last, choice: last.choice } };
  }
  if (last.state === "running" && last.queued) {
    return { do: "run", turnId: last.turnId };
  }
  const reason = last.endReason ?? "not_taken";
  return TIMED_OUT.has(reason)
    ? again(last.attempt + 1)
    : { do: "failed", reason };
}

/**
 * The choice a run at the front makes from its thread's open link: a link
 * its own line opened is a new task's; another's that holds a session hands
 * the run's input to it; another's with no session yet waits for it.
 */
export function routineRunChoice(
  link: SessionLinkRecord,
  sessionId: string | null,
  noticeTs: string,
): RoutineRunChoice | "wait" {
  return threadWorkChoice(link, sessionId, noticeTs);
}
