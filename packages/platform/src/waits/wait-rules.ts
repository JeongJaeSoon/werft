import { createHash } from "node:crypto";
import type {
  ConversationTurnEndReason,
  InboundKind,
  InboundState,
  WaitEndReason,
  WaitHeldReason,
  WaitState,
  WaitTargetKind,
} from "@werft-ai/contracts";
import type { AskedPush } from "../action/ports/asked-push.ts";
import { plain, REPEAT_RUN_STOP_TIMES, repeatRunTimes } from "../repeat-run.ts";

/**
 * The moves a wait's state may make, and only these. `waking` goes back to
 * `waiting` when the woken turn arms again or fails, to `held` when that turn
 * is stopped, or refused by the budget or the session's limit, and to `ended`
 * when it did its work and arms nothing more. A held wait
 * is never woken straight: it goes back to `waiting` and is judged again. An
 * emergency stop holds every open wait, one held already too, so nothing but
 * what lifts the stop's own hold lets it go on.
 */
export const WAIT_TRANSITIONS: Readonly<
  Record<WaitState, readonly WaitState[]>
> = {
  waiting: ["waking", "held", "ended"],
  waking: ["waiting", "held", "ended"],
  held: ["waiting", "held", "ended"],
  ended: [],
};

export function waitMoveAllowed(from: WaitState, to: WaitState): boolean {
  return WAIT_TRANSITIONS[from].includes(to);
}

/** How long a wait lasts when no one says: seven days from arming. */
export const WAIT_DEFAULT_LIFE_MS = 7 * 86_400_000;

/**
 * A wait's end date as it is armed. A woken turn that arms again keeps the
 * date it had, whatever it asks: otherwise the agent would push its own end
 * out for good. A first arming, or one by a turn a person's message started,
 * takes the date asked, or seven days.
 */
export function expiresAtOnArm(input: {
  now: Date;
  asked: Date | null;
  current: Date | null;
  byWokenTurn: boolean;
}): Date {
  if (input.current !== null && input.byWokenTurn) return input.current;
  return input.asked ?? new Date(input.now.getTime() + WAIT_DEFAULT_LIFE_MS);
}

/**
 * How long after its time a wait for one may still wake, when nothing could
 * then: the session was at work, the agent paused, the server down. Past it
 * the wait ends and the person who asked is told.
 */
export const WAIT_TIME_GRACE_MS = 86_400_000;

/** How long a session goes with no person's turn before a chain stops. */
export const WAIT_CHAIN_QUIET_MS = 7 * 86_400_000;

/** How many woken turns in a row say the same before a chain stops. */
export const WAIT_CHAIN_SAME_ANSWERS = REPEAT_RUN_STOP_TIMES;

/**
 * Whether turns that waits woke may not set the next time by themselves: no
 * person had a turn for a week, or the last three woken turns since one did
 * (`answers`, oldest first) said the same. One a person's turn sets is never
 * refused so, however far ahead it is.
 */
export function timeChainOver(input: {
  now: Date;
  lastPersonAt: Date | null;
  answers: readonly (string | null)[];
}): boolean {
  const { now, lastPersonAt, answers } = input;
  if (
    lastPersonAt === null ||
    now.getTime() - lastPersonAt.getTime() >= WAIT_CHAIN_QUIET_MS
  ) {
    return true;
  }
  const last = answers
    .slice(-WAIT_CHAIN_SAME_ANSWERS)
    .map((answer) => answer && plain(answer));
  return (
    last.length === WAIT_CHAIN_SAME_ANSWERS &&
    last.every((answer) => answer && answer === last[0])
  );
}

/** Whether a wait's end date has come. */
export const waitExpired = (now: Date, expiresAt: Date) =>
  now.getTime() >= expiresAt.getTime();

/**
 * Short waits keep their worker beside them for a while after the turn's
 * end, as a failed check is usually fixed at once with what is installed;
 * long ones let it go as any idle worker.
 */
export function waitLength(kind: WaitTargetKind): "short" | "long" {
  return kind === "pr_checks" ? "short" : "long";
}

/**
 * The times Slack is asked again, for one thing that happened, about writers
 * it said nothing of: then a person has to write, as for one who is no member.
 */
export const WAIT_AUTHOR_CHECKS = 3;

/** A question overdue this long is not coming: the wait is judged without it. */
export const WAIT_AUTHOR_CHECK_OVERDUE_MS = 10 * 60_000;

/** The recent failure shapes a wait keeps; a repeat takes at most five. */
export const WAIT_FAILURE_SHAPES_KEPT = 5;

/** Failures in this shape in a row stop a wait instead of waking it. */
export const WAIT_SAME_FAILURE_TIMES = REPEAT_RUN_STOP_TIMES;

const shapeHash = (parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex");

/**
 * The shape of a failed check run: the names of the checks that failed, in
 * order, without the commit, so the same failure on a new push is the same
 * shape. A hash, never the text.
 */
export function ciFailureShape(failedChecks: readonly string[]): string {
  return shapeHash(["checks", ...[...new Set(failedChecks)].sort()]);
}

/** The shape of a push that did not go through: why, as its code. */
export function pushFailureShape(code: string): string {
  return shapeHash(["push", code]);
}

/**
 * The shape of a woken turn that did none of its work, whatever the reason:
 * three of those stop the wait even when each failed in its own way.
 */
export const WOKEN_TURN_FAILED_SHAPE = shapeHash(["turn"]);

const wokenTurnFailed = (shape: string) => shape === WOKEN_TURN_FAILED_SHAPE;

/** How often a push a wait hangs on is looked at: in the database, not GitHub. */
export const WAIT_PUSH_LOOK_EVERY_MS = 15_000;

/**
 * What a wait does while it hangs on a push of its session: `later`, it is on
 * its way or its pull request is; `read`, GitHub can be read; `failed`, the
 * agent hears why; `end`, its turn was stopped or broke off, and no turn may
 * start by itself after that. `number` is the wait's own, null while it has
 * none.
 */
export function pushStands(
  number: number | null,
  push: AskedPush,
):
  | { next: "later" }
  | { next: "read"; pullRequestNumber: number }
  | { next: "failed"; code: string }
  | { next: "end" } {
  if (push.turnCut) return { next: "end" };
  const known = number ?? push.pullRequestNumber;
  const code =
    push.failure ?? (known === null ? push.pullRequestFailure : null);
  if (code !== null) return { next: "failed", code };
  return known !== null && push.pushed
    ? { next: "read", pullRequestNumber: known }
    : { next: "later" };
}

/** What came of what the wait waited for, as far as failures go. */
export type WaitOutcomeSeen =
  | { kind: "failed"; shape: string }
  // The checks passed: their failures start over, the woken turns' do not.
  | { kind: "passed" }
  // A woken turn failed. One a budget or limit refused did not: it goes on
  // once that is lifted, and changes no count.
  | { kind: "turn_failed" }
  // A woken turn did its work.
  | { kind: "turn_done" }
  // A person wrote in the session or thread: so do they.
  | { kind: "person_wrote" }
  // A review, a merge, a reply or a time: no failure, and nothing starts over.
  | { kind: "happened" };

/**
 * What an inbound event of `kind` says as far as failures go, from its facts:
 * failed checks, and a push that did not go through, carry their shape there
 * (`failure_shape`).
 */
export function outcomeSeenIn(
  kind: InboundKind,
  facts: Readonly<Record<string, unknown>>,
): WaitOutcomeSeen {
  if (typeof facts.failure_shape === "string") {
    return { kind: "failed", shape: facts.failure_shape };
  }
  return { kind: kind === "pr_checks" ? "passed" : "happened" };
}

export function nextFailureShapes(
  shapes: readonly string[],
  seen: WaitOutcomeSeen,
): string[] {
  switch (seen.kind) {
    case "failed":
      // The turn woken for it did nothing about it: the one failure, read again.
      if (
        shapes.at(-1) === WOKEN_TURN_FAILED_SHAPE &&
        shapes.includes(seen.shape)
      ) {
        return [...shapes];
      }
      return [...shapes, seen.shape].slice(-WAIT_FAILURE_SHAPES_KEPT);
    case "turn_failed":
      return [...shapes, WOKEN_TURN_FAILED_SHAPE].slice(
        -WAIT_FAILURE_SHAPES_KEPT,
      );
    case "passed":
      return shapes.filter(wokenTurnFailed);
    case "turn_done":
      return shapes.filter((shape) => !wokenTurnFailed(shape));
    case "person_wrote":
      return [];
    case "happened":
      return [...shapes];
  }
}

/** How many woken turns in the kept shapes did none of their work. */
export const wokenTurnsFailed = (shapes: readonly string[]) =>
  shapes.filter(wokenTurnFailed).length;

/**
 * Whether the session a wait carries on in can take its turn now: `open`,
 * `work_stopped` (it waits on a person, stopped, or has a turn cut off),
 * `closed`, `asker_gone` (the person who asked can no longer have it carry
 * on), or `needs_person` (the agent may not carry on there by itself).
 */
export type WaitPlaceStands =
  | "open"
  | "work_stopped"
  | "closed"
  | "asker_gone"
  | "needs_person";

/** The refusals that pass once an amount is raised, so no failure of the wait's. */
export type WaitRefusal = Extract<WaitHeldReason, "budget" | "session_limit">;

export type WaitVerdict =
  | { outcome: "wake" }
  | { outcome: "hold"; reason: WaitHeldReason }
  | { outcome: "end"; reason: WaitEndReason };

/**
 * What to do with a waiting wait whose thing happened, judged in this order:
 * its end date, its place, the agent's budget for its own work, what else
 * would refuse the turn (`refusedBy`), then the same failure three times
 * (`failureShapes` already holds the one just seen) or `turnsFailed` woken
 * turns that did nothing. Only `wake` queues a turn.
 */
export function wakeVerdict(facts: {
  now: Date;
  expiresAt: Date;
  place: WaitPlaceStands;
  budgetTakesAgentWork: boolean;
  refusedBy: WaitRefusal | null;
  failureShapes: readonly string[];
  turnsFailed: number;
}): WaitVerdict {
  if (waitExpired(facts.now, facts.expiresAt)) {
    return { outcome: "end", reason: "expired" };
  }
  if (facts.place === "closed") return { outcome: "end", reason: "place_gone" };
  if (facts.place === "asker_gone" || facts.place === "needs_person") {
    return { outcome: "end", reason: facts.place };
  }
  if (facts.place === "work_stopped") {
    return { outcome: "hold", reason: "work_stopped" };
  }
  if (!facts.budgetTakesAgentWork) return { outcome: "hold", reason: "budget" };
  if (facts.refusedBy !== null) {
    return { outcome: "hold", reason: facts.refusedBy };
  }
  if (
    facts.turnsFailed >= WAIT_SAME_FAILURE_TIMES ||
    repeatRunTimes(facts.failureShapes) >= WAIT_SAME_FAILURE_TIMES
  ) {
    return { outcome: "hold", reason: "same_failure" };
  }
  return { outcome: "wake" };
}

/** How a conversation turn ends when no engine ran it: its queue or a stop ended it. */
const TURN_NOT_RUN: ReadonlySet<ConversationTurnEndReason> = new Set([
  "not_taken",
  "stale",
  "not_queued",
  "concurrency",
  "emergency_stopped",
  "rollout_lowered",
]);

/** How long after a turn that was not run its wait is judged again. */
export const TURN_NOT_RUN_AGAIN_MS = 5 * 60_000;

/**
 * What became of a conversation turn a wait woke, by its decision and why it
 * has none: `done`, `not_run`, for the runtime's part, so no failure of the
 * wait's; `budget`, its call was refused; else `failed`.
 */
export function wokenConversationTurn(turn: {
  decided: boolean;
  endReason: string | null;
}): "done" | "not_run" | "budget" | "failed" {
  if (turn.decided) return "done";
  if (turn.endReason === "budget") return "budget";
  return (TURN_NOT_RUN as ReadonlySet<string | null>).has(turn.endReason)
    ? "not_run"
    : "failed";
}

/**
 * When a wait held for the budget is looked at again: when the next budget
 * month starts, or at its end date if that comes first. Nothing looks at it
 * in between; an admin raising the limit brings it forward.
 */
export function budgetHeldNextCheckAt(input: {
  nextBudgetMonthAt: Date;
  expiresAt: Date;
}): Date {
  return input.nextBudgetMonthAt.getTime() <= input.expiresAt.getTime()
    ? input.nextBudgetMonthAt
    : input.expiresAt;
}

/**
 * A wait held for the budget, looked at again: past its end date it ends
 * however open the budget is, and queues no turn; with the budget still
 * closed to the agent's own work it stays held and tells no one again;
 * otherwise it goes back to waiting and is judged as any waiting wait.
 */
export function budgetHeldVerdict(facts: {
  now: Date;
  expiresAt: Date;
  budgetTakesAgentWork: boolean;
}):
  | { outcome: "end"; reason: "expired" }
  | { outcome: "stay_held" }
  | { outcome: "resume" } {
  if (waitExpired(facts.now, facts.expiresAt)) {
    return { outcome: "end", reason: "expired" };
  }
  return facts.budgetTakesAgentWork
    ? { outcome: "resume" }
    : { outcome: "stay_held" };
}

/** What a wait tells the thread it was armed in. */
export const WAIT_NOTICE_VALUES = [
  "armed",
  // A woken turn's answer partway through, such as each fix of a failed check.
  "woke",
  // Back to waiting after the budget opened again.
  "resumed",
  "held",
  "ended",
] as const;
export type WaitNotice = (typeof WAIT_NOTICE_VALUES)[number];

/**
 * Whether a notice mentions the person who asked: only when the wait ends
 * or stops. What happens on the way is in the thread, unmentioned.
 */
export function mentionsAskedBy(notice: WaitNotice): boolean {
  return notice === "held" || notice === "ended";
}

/**
 * The moves an inbound event's state may make. Only `received` moves; an
 * event that reached its end stays there, and nothing sends it again.
 */
export const INBOUND_TRANSITIONS: Readonly<
  Record<InboundState, readonly InboundState[]>
> = {
  received: ["delivered", "dropped", "failed"],
  delivered: [],
  dropped: [],
  failed: [],
};

export function inboundMoveAllowed(
  from: InboundState,
  to: InboundState,
): boolean {
  return INBOUND_TRANSITIONS[from].includes(to);
}

/** What was seen, with what tells one of its kind from another. */
export type InboundSeen =
  | {
      source: "github_read";
      /**
       * Which of the wait's events this is, by how many ended before it: the
       * same thing seen again while it is open is the same event.
       */
      armNumber: number;
      seen:
        | { kind: "pr_checks"; headSha: string }
        | { kind: "pr_review"; reviewId: string }
        | { kind: "pr_merged"; pullRequestNumber: number };
    }
  /** The push the wait waits on first did not go through. */
  | { source: "werft_push"; armNumber: number; pushIntentId: string }
  /** The time the wait was set for came. */
  | { source: "werft_clock"; armNumber: number; dueAt: Date }
  | { source: "slack"; armNumber: number; appId: string; eventId: string };

/**
 * The key that tells an inbound event from the same one seen again, for its
 * source. The arming goes into it beside what was seen: checks run again on
 * the same commit after the wait was armed again are a new event, not the
 * old one seen twice, and so is a reply whose woken turn failed.
 */
export function inboundDedupeKey(event: InboundSeen): string {
  if (event.source === "slack") {
    const { armNumber, appId, eventId } = event;
    return JSON.stringify(["slack", armNumber, appId, eventId]);
  }
  if (event.source === "werft_push") {
    return JSON.stringify(["werft_push", event.armNumber, event.pushIntentId]);
  }
  if (event.source === "werft_clock") {
    const { armNumber, dueAt } = event;
    return JSON.stringify(["werft_clock", armNumber, dueAt.toISOString()]);
  }
  const { seen } = event;
  const what =
    seen.kind === "pr_checks"
      ? seen.headSha
      : seen.kind === "pr_review"
        ? seen.reviewId
        : String(seen.pullRequestNumber);
  return JSON.stringify(["github_read", event.armNumber, seen.kind, what]);
}
