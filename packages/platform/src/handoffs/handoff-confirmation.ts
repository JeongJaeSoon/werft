import {
  CONFIRMED_ANSWER_REQUEST_TOOL,
  CONFIRMED_ANSWER_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
} from "@werft-ai/contracts";
import { approvalInputHash } from "@werft-ai/runtime-core";
import {
  type CheckedForWorkspace,
  checkedByWerft,
  holdsUnseen,
  maskForReader,
} from "@werft-ai/system";
import type { WerftMcpCall } from "../extensions/index.ts";
import { type GivingPlace, refused } from "./giving-tools.ts";
import type { HandoffConfirmationStore } from "./ports/handoff-confirmations.ts";

// A session that used its person's own MCP account writes to another agent
// for the first time only once that person allows it. The engine asks them
// before every call of the tools below, in each of its modes; the server
// sends nothing they did not allow, whichever tool is called.

const ASKING = {
  handOff: {
    tool: CONFIRMED_HAND_OFF_TOOL,
    request: CONFIRMED_HAND_OFF_REQUEST_TOOL,
  },
  answer: {
    tool: CONFIRMED_ANSWER_TOOL,
    request: CONFIRMED_ANSWER_REQUEST_TOOL,
  },
} as const;

const NOT_THEIRS =
  "Not sent: this session used a person's own account, so only that person can allow the first thing written to this agent, and this turn is not theirs. Do what you can yourself, and say in your reply what is left.";
const HIDDEN =
  "Not sent, and nobody was asked: part of this text is hidden from people, as a password, key or token is. Write it again without that part.";
const UNSEEN =
  "Not sent, and nobody was asked: this text holds characters people cannot see, or that change the order they read it in, such as zero-width, direction and tag characters. Write it again without them.";
const NOT_ALLOWED =
  "Not sent: the person whose own account this session used has not allowed this very text for this agent. Do what you can yourself, and say in your reply what is left.";
const askFirst = (tool: string) =>
  `Not sent yet: this session used the own account of the person who asked, so they allow the first thing written to each agent. Call \`${tool}\` with the same arguments: they are shown the agent and the text, and it goes once they allow it. If you have no tool of that name, nothing can be sent to that agent from here. Then, and when they deny it or nobody answers, do what you can yourself and say in your reply what is left.`;

/** Told a DM's turn, where nobody can be asked: a task it opens asks them. */
export const ASKED_IN_TASK = refused(
  "Not sent: this conversation read what a task found with the person's own account, so they allow the first thing written to each agent, and they are asked in a task, not here. End this turn with `spawn_task`: say in its goal which agent is to be handed what, with all that agent needs to know. It asks them there and hands the work on once they allow it. If you cannot start a task, do what you can yourself and say in your reply what is left.",
);

type Hold<Call> = NonNullable<GivingPlace<Call>["holds"]>;

/** A call with the arguments as the model sent them, which are what is allowed. */
export type AskedCall = { call: WerftMcpCall; sent: unknown };

export function handoffConfirmation(
  store: HandoffConfirmationStore,
  checked: CheckedForWorkspace = checkedByWerft,
): {
  /** Of a call no person is asked about. */
  unasked: Hold<WerftMcpCall>;
  /** Of a call the engine asked a person about. */
  asked: Hold<AskedCall>;
} {
  /** Null once it may go; `ask` while the person of the turn must allow it. */
  const judge = async (
    sessionId: string,
    { turn, to, written }: Parameters<Hold<unknown>>[1],
  ) => {
    const awaiting = await store.awaiting(sessionId, to);
    if (awaiting.length === 0) return null;
    const asker = turn.asker?.userId;
    if (awaiting.some((userId) => userId !== asker)) return refused(NOT_THEIRS);
    if (Object.values(written).some(holdsUnseen)) return refused(UNSEEN);
    const shown = await checked({ sessionId }, () => maskForReader(written), {
      pushBlockingOnly: true,
    });
    return JSON.stringify(shown) === JSON.stringify(written)
      ? "ask"
      : refused(HIDDEN);
  };
  return {
    async unasked({ sessionId }, writing) {
      const judged = await judge(sessionId, writing);
      return judged === "ask"
        ? refused(askFirst(ASKING[writing.does].tool))
        : judged;
    },

    async asked({ call: { sessionId, attemptId }, sent }, writing) {
      const judged = await judge(sessionId, writing);
      if (judged !== "ask") return judged;
      const { request } = ASKING[writing.does];
      const allow = await store.spend(
        { sessionId, attemptId },
        { tool: request, inputHash: approvalInputHash(request, sent ?? {}) },
      );
      // The worker says what the person is shown, and it is not trusted to:
      // what goes is what was on their card.
      const shown = new Map(Object.entries(allow?.shown ?? {}));
      const asShown = Object.entries(writing.written).every(
        ([name, value]) => shown.get(name)?.trim() === value,
      );
      return asShown && allow?.userId === writing.turn.asker?.userId
        ? null
        : refused(NOT_ALLOWED);
    },
  };
}
