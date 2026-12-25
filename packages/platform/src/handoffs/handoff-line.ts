import type {
  HandoffEndReason,
  HandoffId,
  HandoffLineStanding,
  HandoffMessageKind,
  HandoffState,
  SessionId,
} from "@werft-ai/contracts";

/** One handoff of those a turn made, as the thread's line tells of it. */
export type HandoffLineWork = {
  id: HandoffId;
  receiverName: string | null;
  standing: HandoffLineStanding;
  /**
   * Whether those the line is drawn for may read what was said: false leaves
   * who wrote, and neither title, text nor session.
   */
  readable: boolean;
  title: string | null;
  sessionId: SessionId | null;
  messages: { kind: HandoffMessageKind; text: string | null }[];
};

/** All the work one turn handed on: the one line its thread has for it. */
export type HandoffLine = {
  giverName: string | null;
  askerName: string | null;
  works: HandoffLineWork[];
};

/** What decides whom a handoff waits for, as its line says it. */
export type HandoffLineFacts = {
  state: HandoffState;
  endReason: HandoffEndReason | null;
  /** Its session waits for a person to allow or answer something. */
  awaitsApproval: boolean;
  /** Its last question has not been brought to the giver yet. */
  questionOnItsWay: boolean;
  /** A turn of the giver runs, which may be the one that answers. */
  giverAtWork: boolean;
  /** What it came to was told to nobody: every turn it woke failed. */
  neverTold: boolean;
};

const STOPPED: ReadonlySet<HandoffEndReason | null> = new Set([
  "stopped",
  "giver_stopped",
  "source_deleted",
]);

export function handoffStanding(facts: HandoffLineFacts): HandoffLineStanding {
  switch (facts.state) {
    case "opening":
    case "working":
      return facts.awaitsApproval ? "approval" : "receiver";
    case "asking":
      return facts.questionOnItsWay || facts.giverAtWork ? "giver" : "asker";
    case "held":
      return "asker";
    case "ended":
      if (facts.neverTold || STOPPED.has(facts.endReason)) return "stopped";
      return facts.endReason === "done" ? "done" : "failed";
  }
}

const OVER: ReadonlySet<HandoffLineStanding> = new Set([
  "done",
  "failed",
  "stopped",
]);

export const handoffOver = (standing: HandoffLineStanding): boolean =>
  OVER.has(standing);

// Going on, what needs a person first: nothing else moves it. Over, a result
// says more than a failure, and a failure more than a stop.
const SAID_FIRST: readonly HandoffLineStanding[] = [
  "approval",
  "asker",
  "receiver",
  "giver",
  "done",
  "failed",
  "stopped",
];

/** What the line's first words say of all of its work, and of which agents. */
export function handoffLineHead({ giverName, askerName, works }: HandoffLine): {
  standing: HandoffLineStanding;
  agents: (string | null)[];
  person: string | null;
  messages: number;
} {
  const standing =
    SAID_FIRST.find((one) => works.some((work) => work.standing === one)) ??
    "stopped";
  return {
    standing,
    agents:
      standing === "giver"
        ? [giverName]
        : works
            .filter((work) => work.standing === standing)
            .map(({ receiverName }) => receiverName),
    person: askerName,
    messages: works.reduce((sum, { messages }) => sum + messages.length, 0),
  };
}
