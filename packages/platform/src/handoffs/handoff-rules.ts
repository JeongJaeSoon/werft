import type {
  HandOffRefusal,
  HandoffEndReason,
  HandoffId,
  HandoffState,
  RequesterAuth,
} from "@werft-ai/contracts";
import {
  plain,
  REPEAT_RUN_QUIET_MS,
  REPEAT_RUN_STOP_TIMES,
  repeatRunTimes,
} from "../repeat-run.ts";
import type { ToldChannels } from "../sessions/ports/session-unit-of-work.ts";

// The pure rules of handoffs: from which turn an agent hands work on, when
// what came back wakes it, and when the two wait for a person.

/** The moves a handoff's state may make, and only these. */
export const HANDOFF_TRANSITIONS: Readonly<
  Record<HandoffState, readonly HandoffState[]>
> = {
  opening: ["working", "ended"],
  working: ["asking", "held", "ended"],
  asking: ["working", "ended"],
  // The giver answers from a person's turn; nothing else lets it go on.
  held: ["working", "ended"],
  ended: [],
};

export function handoffMoveAllowed(
  from: HandoffState,
  to: HandoffState,
): boolean {
  return HANDOFF_TRANSITIONS[from].includes(to);
}

/** What the turn that would hand work on is, as the server reads it. */
export type HandingTurn = {
  /** Its session does work another agent handed it. */
  handed: boolean;
  /** It is a conversation's turn of the assistant, which hands on in a task. */
  assistantTalk: boolean;
  /** Whether a person's word began the work, however the turn was woken. */
  begunByPerson: boolean;
  /** Whether that person is known by an account of theirs here. */
  personLinked: boolean;
  wokenBy: "person" | "handoff" | "other";
  place: "web_conversation" | "other";
  /** Who reads the channel it answers in; `company` where it has none. */
  readers: "company" | "shared" | "unknown";
  /** Whether all it read may be told where it answers (`ChannelReadStanding.open`). */
  readsOpen: boolean;
};

/**
 * Why the turn may not hand work on, or null. What the person who began it
 * may do is not judged here: that is the policy's, at every handoff.
 */
export function handOffRefusal(turn: HandingTurn): HandOffRefusal | null {
  if (turn.assistantTalk) return "assistant";
  if (turn.handed) return "handed_work";
  if (!turn.begunByPerson) return "not_asked_by_person";
  if (turn.wokenBy === "other") return "not_a_person_turn";
  if (turn.place === "web_conversation") return "web_conversation";
  if (!turn.personLinked) return "account_not_linked";
  if (turn.readers !== "company") return "shared_channel";
  if (!turn.readsOpen) return "read_elsewhere";
  return null;
}

/**
 * Whose word a turn is, by the requester it is stored with. A person is one
 * signed in on the web or known by their Slack account: a key of theirs may
 * be a script's. What came back from other agents names them in `via`.
 */
export function turnBegunBy(requester: {
  kind: string | null;
  auth: RequesterAuth | null;
}): Pick<HandingTurn, "begunByPerson" | "personLinked" | "wokenBy"> {
  const { kind, auth } = requester;
  if (auth !== null && "root" in auth) {
    return {
      begunByPerson: auth.root?.requester_kind === "user",
      personLinked: true,
      wokenBy: "other",
    };
  }
  const signedIn =
    auth?.method === "web_session" || auth?.method === "slack_link";
  return {
    begunByPerson: kind === "user" && signedIn,
    personLinked: true,
    wokenBy: (auth?.via?.length ?? 0) > 0 ? "handoff" : "person",
  };
}

/**
 * Whether work kept from those who may not read the channels `kept` is kept
 * from those who may not read `told` as well.
 */
export function toldCovers(
  kept: ToldChannels | null,
  told: ToldChannels | null,
): boolean {
  if (told === null) return true;
  if (kept === null) return false;
  const { channels } = kept;
  return (
    channels === null ||
    (told.channels?.every((id) => channels.includes(id)) ?? false)
  );
}

/** One handoff of those a turn made, as what came back is judged. */
export type HandoffReturn = {
  id: HandoffId;
  state: HandoffState;
  endReason: HandoffEndReason | null;
  /** One of the pieces the giver split its own work into. */
  piece: boolean;
  /** A turn of the giver took what came back last, or none ever will. */
  told: boolean;
};

/**
 * Which of the handoffs one turn made wake their giver now: a question and
 * an end with no result at once, results together once none is worked on. One
 * that waits for an answer holds no result back: a person may never give it.
 * A piece of the giver's own work that came to nothing waits as a result
 * does: what was done and what was not is told of together.
 */
export function returnsDue(made: readonly HandoffReturn[]): HandoffId[] {
  const atWork = ({ state }: HandoffReturn) =>
    state === "opening" || state === "working";
  const noneAtWork = !made.some(atWork);
  return made
    .filter(
      (one) =>
        !one.told &&
        !atWork(one) &&
        (noneAtWork ||
          one.state !== "ended" ||
          (one.endReason !== "done" && !one.piece)),
    )
    .map(({ id }) => id);
}

/**
 * Where a conversation turn is that what came back woke. `again`: it decided
 * nothing, and the next one is told the same. `given_up`: no other is.
 */
export const HANDOFF_WAKE_STATES = [
  "open",
  "taken",
  "again",
  "given_up",
] as const;
export type HandoffWakeState = (typeof HANDOFF_WAKE_STATES)[number];

/** How often the work of such a turn may fail before it is left. */
export const HANDOFF_WAKE_FAILURES = 3;
/** How long the words of one not run are kept trying. */
export const HANDOFF_WAKE_AGAIN_FOR_MS = 60 * 60_000;

/**
 * What an ended turn's wake becomes. `stopped`: a person or an owner ended
 * it, and it is not brought back. One not run counts as no failure, and waits
 * a while before the next, as null says; one the budget refused does too, and
 * is kept until there is room.
 */
export function handoffWakeMove(wake: {
  end: "done" | "not_run" | "budget" | "failed" | "stopped";
  /** Of the tries before this one. */
  failures: number;
  now: Date;
  endedAt: Date;
  firstWokenAt: Date;
  /** How long after one not run the next is. */
  againInMs: number;
}): { state: Exclude<HandoffWakeState, "open">; failures: number } | null {
  const { end, failures, now } = wake;
  if (end === "done") return { state: "taken", failures };
  if (end === "stopped") return { state: "given_up", failures };
  if (end === "failed") {
    const failed = failures + 1;
    return {
      state: failed >= HANDOFF_WAKE_FAILURES ? "given_up" : "again",
      failures: failed,
    };
  }
  const since = (at: Date) => now.getTime() - at.getTime();
  if (
    end === "not_run" &&
    since(wake.firstWokenAt) >= HANDOFF_WAKE_AGAIN_FOR_MS
  ) {
    return { state: "given_up", failures };
  }
  return since(wake.endedAt) >= wake.againInMs
    ? { state: "again", failures }
    : null;
}

/** What one agent said to the other, and what it got back. */
export type HandoffExchange = { said: string; back: string };

/** What two agents said to each other since a person last wrote. */
export type HandoffTalk = {
  now: Date;
  /** Oldest first. */
  exchanges: readonly HandoffExchange[];
  /** When the first question since the person or the last result came; null for none. */
  askingSince: Date | null;
  /** How long the receiver has worked since then: no quiet time. */
  workedMs: number;
};

/** Whether the two may go on, or wait until a person writes to the giver. */
export function handoffTalkVerdict(
  talk: HandoffTalk,
): "run" | "wait_for_person" {
  const shapes = talk.exchanges.map(({ said, back }) =>
    JSON.stringify([plain(said), plain(back)]),
  );
  if (repeatRunTimes(shapes) >= REPEAT_RUN_STOP_TIMES) return "wait_for_person";
  if (talk.askingSince === null) return "run";
  const quiet = talk.now.getTime() - talk.askingSince.getTime() - talk.workedMs;
  return quiet >= REPEAT_RUN_QUIET_MS ? "wait_for_person" : "run";
}
