import { createHash } from "node:crypto";
import {
  WAIT_DEFAULT_DAYS,
  WAIT_FAILURE_SHAPES_KEPT,
  type WaitEndReason,
  type WaitHeldReason,
  type WaitTargetKind,
} from "@werft-ai/contracts/waits";
import {
  BOT_TALK_SAME_SHAPE_TIMES,
  repeatTimes,
} from "../surface/ports/bot-talk.ts";

// The rules a wait is judged by, apart from where it is stored and how it
// is watched: what is waited for, when it ends, when it wakes, who hears of
// it, and which session carries the work on.

/**
 * Whether the worker stays by the work after the turn that set the wait:
 * a pull request's checks end soon and a failure is retried at once, so it
 * stays (`short`); a review, a merge or an answer may take a day, so it
 * goes (`long`). Told by what is waited for, never by a guess of how long.
 */
export type WaitLength = "short" | "long";

export function waitLengthOf(target: WaitTargetKind): WaitLength {
  return target === "pr_checks" ? "short" : "long";
}

const DAY_MS = 86_400_000;

/**
 * When a wait ends: `days` from `now` as the person said, or
 * WAIT_DEFAULT_DAYS. Set again from the turn it woke, it keeps the end it
 * had: only a turn a person started moves it, or the agent would put it off
 * for good, seven days at a time. Any number of days is taken; one that is
 * no positive number is the default.
 */
export function waitExpiresAt(input: {
  now: Date;
  days: number | null;
  setAgain: { expiresAt: Date; byPerson: boolean } | null;
}): Date {
  if (input.setAgain !== null && !input.setAgain.byPerson) {
    return input.setAgain.expiresAt;
  }
  const days =
    input.days !== null && Number.isFinite(input.days) && input.days > 0
      ? input.days
      : WAIT_DEFAULT_DAYS;
  return new Date(input.now.getTime() + days * DAY_MS);
}

const shapeHash = (parts: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex");

/**
 * The shape of a checks failure: the names of the checks that failed, in
 * order, the commit left out, so the same checks failing on a new commit is
 * the same shape. Null when none failed. Kept as a hash, never as text.
 */
export function checksFailureShape(failed: readonly string[]): string | null {
  if (failed.length === 0) return null;
  return shapeHash(["checks", [...new Set(failed)].sort()]);
}

/** The shape of a woken turn that itself ended in failure: its reason. */
export function turnFailureShape(reason: string): string {
  return shapeHash(["turn", reason]);
}

/**
 * What a wait's kept shapes become: a failure is added and only the last
 * WAIT_FAILURE_SHAPES_KEPT stay; checks that passed, or a person who wrote
 * in the session or thread, start them over. Anything else (a review, a
 * merge, an answer) leaves them as they are.
 */
export type ShapeChange = { failed: string } | "cleared" | null;

export function nextFailureShapes(
  kept: readonly string[],
  change: ShapeChange,
): string[] {
  if (change === "cleared") return [];
  if (change === null) return [...kept];
  return [...kept, change.failed].slice(-WAIT_FAILURE_SHAPES_KEPT);
}

/** Where the work a wait would wake stands, read when it would wake. */
export type WaitPlace =
  | "open"
  // The session waits on a person's answer, is stopped, or its turn was cut.
  | "work_stopped"
  // The session or thread is closed or gone.
  | "gone"
  // The person who set it can no longer reach the agent or the thread.
  | "asker_left";

export type WakeFacts = {
  now: Date;
  expiresAt: Date;
  place: WaitPlace;
  /** `budgetTakesAgentWork` of the agent's account, read now. */
  budgetTakesAgentWork: boolean;
  /** The shapes kept before what came now, oldest first. */
  failureShapes: readonly string[];
  /** A person wrote in the session or thread since the last wake. */
  personWroteSince: boolean;
  /** What came now does to them. */
  change: ShapeChange;
};

export type WakeVerdict =
  | { outcome: "wake"; failureShapes: string[] }
  | { outcome: "hold"; reason: WaitHeldReason; failureShapes: string[] }
  | { outcome: "end"; reason: WaitEndReason };

/**
 * Whether what a wait waited for wakes its work, judged at the one moment
 * it would: its end first, then where the work stands, then the budget,
 * then the same failure. The third failure of one shape in a run (A A A, or
 * A B A B A) holds it instead of waking: the agent had two tries. A held
 * wait keeps its shapes as they were, and is judged again when let go.
 */
export function wakeVerdict(facts: WakeFacts): WakeVerdict {
  const kept = [...facts.failureShapes];
  if (facts.now.getTime() >= facts.expiresAt.getTime()) {
    return { outcome: "end", reason: "expired" };
  }
  if (facts.place === "gone") return { outcome: "end", reason: "place_gone" };
  if (facts.place === "asker_left") {
    return { outcome: "end", reason: "asker_left" };
  }
  if (facts.place === "work_stopped") {
    return { outcome: "hold", reason: "work_stopped", failureShapes: kept };
  }
  if (!facts.budgetTakesAgentWork) {
    return { outcome: "hold", reason: "budget", failureShapes: kept };
  }
  const shapes = nextFailureShapes(
    facts.personWroteSince ? nextFailureShapes(kept, "cleared") : kept,
    facts.change,
  );
  if (repeatTimes(shapes) >= BOT_TALK_SAME_SHAPE_TIMES) {
    return { outcome: "hold", reason: "same_failure", failureShapes: shapes };
  }
  return { outcome: "wake", failureShapes: shapes };
}

/**
 * Why a wait may not be set: an agent with no budget limit has no line its
 * own work stops at, so nothing would stop a chain of wakes but its end.
 */
export function waitSetRefusal(input: {
  agentBudgetLimited: boolean;
}): "budget_refused" | null {
  return input.agentBudgetLimited ? null : "budget_refused";
}

/** Who set a wait: never the agent, so the chain always has a person to tell. */
export type WaitAsker = { kind: "user" | "api_key"; id: string };

/**
 * Who a wait set by a turn belongs to: whoever set it first. A woken turn
 * that sets it again does not take it over, however many times the chain
 * goes round.
 */
export function waitAskerOf(input: {
  existing: WaitAsker | null;
  turnAsker: WaitAsker;
}): WaitAsker {
  return input.existing ?? input.turnAsker;
}

/**
 * Whether its asker is told of what came of a wait: when its chain ends
 * (the woken turn set nothing more, or its end passed) and when it is held,
 * not at every wake in between, which the thread shows anyway.
 */
export function waitTellsAsker(
  verdict: WakeVerdict | { outcome: "done" },
): boolean {
  return verdict.outcome !== "wake";
}

/** The outbox key that tells a wait's asker once for each wake count. */
export function waitToldKey(waitId: string, wakeCount: number): string {
  return `wait-told:${waitId}:${wakeCount}`;
}

/**
 * The session a wait set in a conversation carries its work on, chosen by
 * the server, not the model: the thread's open task first; else the
 * agent's other session that opened the pull request waited for, when the
 * asker may instruct it, since only that session may push to its branch;
 * else a new session in the thread.
 */
export type WaitContinuation =
  | { place: "thread_session"; sessionId: string }
  | { place: "pr_session"; sessionId: string }
  | { place: "new_session" };

export function waitContinuationOf(input: {
  threadSessionId: string | null;
  prSession: { sessionId: string; askerMayInstruct: boolean } | null;
}): WaitContinuation {
  if (input.threadSessionId !== null) {
    return { place: "thread_session", sessionId: input.threadSessionId };
  }
  if (input.prSession?.askerMayInstruct === true) {
    return { place: "pr_session", sessionId: input.prSession.sessionId };
  }
  return { place: "new_session" };
}
