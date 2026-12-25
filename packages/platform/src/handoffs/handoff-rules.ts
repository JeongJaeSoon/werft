import type {
  HandOffRefusal,
  HandoffEndReason,
  HandoffId,
  HandoffState,
} from "@werft-ai/contracts";
import {
  plain,
  REPEAT_RUN_QUIET_MS,
  REPEAT_RUN_STOP_TIMES,
  repeatRunTimes,
} from "../repeat-run.ts";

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
  /** Whether a person's word began the work, however the turn was woken. */
  begunByPerson: boolean;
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
  if (turn.handed) return "handed_work";
  if (!turn.begunByPerson) return "not_asked_by_person";
  if (turn.wokenBy === "other") return "not_a_person_turn";
  if (turn.place === "web_conversation") return "web_conversation";
  if (turn.readers !== "company") return "shared_channel";
  if (!turn.readsOpen) return "read_elsewhere";
  return null;
}

/** An end the giver is not told of: it stopped, or what it asked is deleted. */
const SILENT_ENDS: ReadonlySet<HandoffEndReason> = new Set([
  "giver_stopped",
  "source_deleted",
]);

/** One handoff of those a turn made, as what came back is judged. */
export type HandoffReturn = {
  id: HandoffId;
  state: HandoffState;
  endReason: HandoffEndReason | null;
  /** What came back last has woken the giver, or been read by a turn of it. */
  told: boolean;
};

/**
 * Which of the handoffs one turn made wake their giver now: a question and
 * an end with no result at once, results together once none is open. What is
 * held waits for a person, and keeps the results of the others back.
 */
export function returnsDue(made: readonly HandoffReturn[]): HandoffId[] {
  const untold = made.filter(
    ({ told, endReason }) =>
      !told && !(endReason !== null && SILENT_ENDS.has(endReason)),
  );
  const allEnded = made.every(({ state }) => state === "ended");
  return untold
    .filter(
      ({ state, endReason }) =>
        state === "asking" ||
        (state === "ended" && (allEnded || endReason !== "done")),
    )
    .map(({ id }) => id);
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
