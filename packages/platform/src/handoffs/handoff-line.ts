import {
  HANDOFF_BUDGET_ENDS,
  type HandoffEndReason,
  type HandoffFailure,
  type HandoffId,
  type HandoffLineStanding,
  type HandoffMessageKind,
  type HandoffState,
  type SessionId,
} from "@werft-ai/contracts";

/** One handoff of those a turn made, as the thread's line tells of it. */
export type HandoffLineWork = {
  id: HandoffId;
  receiverId: string;
  receiverName: string | null;
  standing: HandoffLineStanding;
  /**
   * Whether those the line is drawn for may read what was said: false leaves
   * who wrote and how it ended, and neither title, text nor session.
   */
  readable: boolean;
  title: string | null;
  /** Why it ended, where the receiver did not say so itself. */
  failure: HandoffFailure | null;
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
  /** As `GivenHandoff.unconfirmed`. */
  unconfirmed: boolean;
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
      if (facts.unconfirmed) return "unconfirmed";
      return facts.awaitsApproval ? "approval" : "receiver";
    case "asking":
      return facts.questionOnItsWay || facts.giverAtWork ? "giver" : "asker";
    case "held":
      return "asker";
    case "ended":
      if (facts.endReason === "done")
        return facts.neverTold ? "untold" : "done";
      return facts.neverTold || STOPPED.has(facts.endReason)
        ? "stopped"
        : "failed";
  }
}

const OVER: ReadonlySet<HandoffLineStanding> = new Set([
  "done",
  "failed",
  "untold",
  "stopped",
]);

export const handoffOver = (standing: HandoffLineStanding): boolean =>
  OVER.has(standing);

/** An end the line has to give the reason of: a result or a refusal does. */
export const handoffFailure = (
  reason: HandoffEndReason | null,
): HandoffFailure | null =>
  reason === "done" || reason === "declined" ? null : reason;

/** The line for a channel others than members read: no word of a budget. */
export const handoffLineOutside = (line: HandoffLine): HandoffLine => ({
  ...line,
  works: line.works.map((work) => ({
    ...work,
    failure:
      work.failure !== null && HANDOFF_BUDGET_ENDS.has(work.failure)
        ? null
        : work.failure,
  })),
});

const KEPT: Partial<Record<HandoffLineStanding, HandoffLineStanding>> = {
  receiver: "handed",
  giver: "asked",
  asker: "asked",
};

/**
 * The line as it stands in Slack until the next edit. An edit folds what a
 * reader has open, so only these make one: work handed on, a person waited
 * for and no more, an answer come back, a question asked, that nobody can say
 * whether it goes on, and the end. What else changes between them, that the
 * work goes on or waits for whose answer, is left out: the line says what
 * happened, which stays true.
 */
export const handoffLineKept = (line: HandoffLine): HandoffLine => ({
  ...line,
  works: line.works.map((work) => ({
    ...work,
    standing: KEPT[work.standing] ?? work.standing,
  })),
});

// Going on, what needs a person first: nothing else moves it. Over, a result
// says more than a failure, and a failure more than a stop.
const SAID_FIRST: readonly HandoffLineStanding[] = [
  "approval",
  "asker",
  "asked",
  "unconfirmed",
  "receiver",
  "handed",
  "giver",
  "done",
  "failed",
  "untold",
  "stopped",
];

/**
 * What the line's first words say of all of its work, and of which agents,
 * each once: once it is over, of all of them, with how much was not done; of
 * a result nobody was told, only of those who have one.
 */
export function handoffLineHead({ giverName, askerName, works }: HandoffLine): {
  standing: HandoffLineStanding;
  agents: (string | null)[];
  person: string | null;
  notDone: number;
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
        : [
            ...new Map(
              works
                .filter(
                  (work) =>
                    (handoffOver(standing) && standing !== "untold") ||
                    work.standing === standing,
                )
                .map((work) => [work.receiverId, work.receiverName]),
            ).values(),
          ],
    person: askerName,
    notDone: works.filter(
      (work) => work.standing === "failed" || work.standing === "stopped",
    ).length,
    messages: works.reduce((sum, { messages }) => sum + messages.length, 0),
  };
}
