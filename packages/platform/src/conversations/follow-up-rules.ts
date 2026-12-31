import {
  type ConversationKind,
  type ConversationTurnDecision,
  type ConversationTurnRequesterKind,
  SCHEDULED_TURN_GRACE_MS,
  type SlackChannelSharing,
  type SlackUserKind,
  slackUnheardReasonOf,
} from "@werft-ai/contracts";
import type {
  FollowUpChainHold,
  FollowUpSetRefusal,
} from "@werft-ai/contracts/follow-ups";
import { plain } from "../repeat-run.ts";
import { BOT_TALK_SAME_SHAPE_TIMES } from "../surface/ports/bot-talk.ts";

// The pure rules of follow-ups: which turn may set one where it is, when a
// chain of woken turns waits for a person, and what a due follow-up does
// next. Times are epoch ms.

/**
 * Whether a woken turn may set its thread's next follow-up, and after how
 * many woken turns of one shape with no person between the chain waits for
 * one. The owner's answer moves this line only.
 */
export const WOKEN_TURN_REARM: "never" | { waitsForPersonAt: number } = {
  waitsForPersonAt: BOT_TALK_SAME_SHAPE_TIMES,
};

/**
 * What the turn is, as its queue row reads: a person called the agent, the
 * agent took up posts nobody addressed to it (overheard or engaged), or a
 * follow-up woke it.
 */
export type FollowUpTurnKind = "called" | "unasked" | "woken";

/** What happened in a thread, oldest first: a person's post, or a woken turn that ended. */
export type FollowUpThreadEvent =
  | { by: "person" }
  | {
      by: "woken_turn";
      /** Null for a turn that ended with no decision. */
      decision: ConversationTurnDecision | null;
      answerText: string | null;
    };

/**
 * A woken turn's shape: it stayed quiet, or what it said. A proposal, a
 * turn with no decision and a person's post have none and break a chain.
 */
function shapeOf(event: FollowUpThreadEvent): string | null {
  if (event.by !== "woken_turn") return null;
  if (event.decision === "no_reply") return JSON.stringify(["quiet"]);
  if (event.decision === "reply" && event.answerText !== null) {
    return JSON.stringify(["reply", plain(event.answerText)]);
  }
  return null;
}

/** How many woken turns in a row, at the thread's end, came back one way. */
export function followUpChainTimes(
  events: readonly FollowUpThreadEvent[],
): number {
  const last = events.at(-1);
  const shape = last === undefined ? null : shapeOf(last);
  if (shape === null) return 0;
  let times = 0;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event === undefined || shapeOf(event) !== shape) break;
    times += 1;
  }
  return times;
}

/**
 * Whether the chain of woken turns waits for a person: read when a woken
 * turn sets the next follow-up and again when that one is due, so a chain
 * of one shape wakes exactly that many times.
 */
export function followUpChainWaits(
  events: readonly FollowUpThreadEvent[],
  rearm: typeof WOKEN_TURN_REARM = WOKEN_TURN_REARM,
): boolean {
  if (rearm === "never") return false;
  return followUpChainTimes(events) >= rearm.waitsForPersonAt;
}

/** How long a thread goes with no person's post before a chain is held. */
export const FOLLOW_UP_THREAD_QUIET_MS = 7 * 24 * 60 * 60_000;

/**
 * Whether no person posted in the thread for a week by `now`. With no
 * person's post known there is nothing to say one is there, so it is quiet.
 */
export function followUpThreadQuiet(
  lastPersonAt: number | null,
  now: number,
): boolean {
  return (
    lastPersonAt === null || now - lastPersonAt >= FOLLOW_UP_THREAD_QUIET_MS
  );
}

/**
 * Why a follow-up's chain is held for a person, or null while it goes on:
 * read when a woken turn sets the next one and again when that one is due.
 * One a person set is never held, so "look again in two weeks" wakes in two
 * weeks; only what woken turns set is. The same shape three times is read
 * first.
 */
export function followUpHold(
  input: {
    armedBy: "person" | "woken";
    thread: readonly FollowUpThreadEvent[];
    lastPersonAt: number | null;
    now: number;
  },
  rearm: typeof WOKEN_TURN_REARM = WOKEN_TURN_REARM,
): FollowUpChainHold | null {
  if (input.armedBy === "person") return null;
  if (followUpChainWaits(input.thread, rearm)) return "waits_for_person";
  if (followUpThreadQuiet(input.lastPersonAt, input.now)) return "thread_quiet";
  return null;
}

export type FollowUpSetting =
  | { outcome: "set" }
  | { outcome: "refused"; reason: FollowUpSetRefusal };

/**
 * Whether a turn may set a follow-up where it is. Only a person's call or a
 * woken turn, in a channel thread whose audience is known to be this
 * organization's: a Slack bot, an unasked turn, a routine and an operator
 * never set one. `author` is the person who asked: for a woken turn, the
 * first of its chain. The agent's budget must take its own work, and
 * a woken turn's chain must not be held.
 */
export function followUpSetting(
  input: {
    requesterKind: ConversationTurnRequesterKind;
    turn: FollowUpTurnKind;
    place: ConversationKind;
    sharing: SlackChannelSharing | null;
    author: SlackUserKind | null;
    agentBudgetTakes: boolean;
    thread: readonly FollowUpThreadEvent[];
    /** When a person last posted in the thread; null when none is known. */
    lastPersonAt: number | null;
    now: number;
  },
  rearm: typeof WOKEN_TURN_REARM = WOKEN_TURN_REARM,
): FollowUpSetting {
  const refused = (reason: FollowUpSetRefusal) =>
    ({ outcome: "refused", reason }) as const;
  const personCalled =
    (input.requesterKind === "user" || input.requesterKind === "slack_user") &&
    input.turn === "called";
  const woken =
    input.requesterKind === "agent" &&
    input.turn === "woken" &&
    rearm !== "never";
  if (!personCalled && !woken) return refused("tool_not_allowed");
  if (input.place !== "channel") return refused("dm_not_supported");
  const unheard = slackUnheardReasonOf({
    sharing: input.sharing,
    author: input.author,
  });
  if (unheard !== null) return refused(unheard);
  if (!input.agentBudgetTakes) return refused("budget_refused");
  const hold = followUpHold(
    { ...input, armedBy: woken ? "woken" : "person" },
    rearm,
  );
  if (hold !== null) return refused(hold);
  return { outcome: "set" };
}

/** A due follow-up's latest try in its thread's line. */
export type FollowUpTry = {
  attempt: number;
  state: "running" | "decided" | "no_decision";
  /** Its row still waits in the line. */
  queued: boolean;
  /** It decided what is not in its thread, or done, yet. */
  underWay?: true;
  /** Why it ended with no decision, the turn's word or else the line's. */
  endReason: string | null;
};

export type FollowUpNext =
  | { do: "wait" }
  | { do: "queue"; attempt: number }
  | { do: "woken" }
  | { do: "server_down" };

const TIMED_OUT = new Set(["not_taken", "stale"]);

/**
 * The step a follow-up takes from its latest try. Within the grace of its
 * time a try is queued, and one the line ended untaken is queued again at
 * the back; past it the server was down and nothing runs late. A try that
 * ran, decided or not, is the follow-up woken: it is not run twice.
 */
export function followUpNext(
  last: FollowUpTry | null,
  now: number,
  dueAt: number,
): FollowUpNext {
  const inTime = now < dueAt + SCHEDULED_TURN_GRACE_MS;
  const again = (attempt: number): FollowUpNext =>
    inTime ? { do: "queue", attempt } : { do: "server_down" };
  if (last === null) return now < dueAt ? { do: "wait" } : again(1);
  if (last.state === "decided") {
    // Until then a stop of its thread's work may still take it back. No longer
    // than the grace: a post held in the outbox may never go.
    return { do: last.underWay && inTime ? "wait" : "woken" };
  }
  if (last.state === "running" && last.queued) return { do: "wait" };
  return TIMED_OUT.has(last.endReason ?? "not_taken")
    ? again(last.attempt + 1)
    : { do: "woken" };
}
