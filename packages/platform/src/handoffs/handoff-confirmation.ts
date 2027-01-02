import {
  CONFIRMED_ANSWER_REQUEST_TOOL,
  CONFIRMED_ANSWER_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { checkedAside, holdsUnseen, maskForReader } from "@werft-ai/system";
import { errorResult, type WerftMcpCall } from "../extensions/index.ts";
import type { GivingPlace } from "./giving-tools.ts";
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
  // Its person is asked in no session that may be split: it is refused there.
  split: {
    tool: CONFIRMED_HAND_OFF_TOOL,
    request: CONFIRMED_HAND_OFF_REQUEST_TOOL,
  },
  answer: {
    tool: CONFIRMED_ANSWER_TOOL,
    request: CONFIRMED_ANSWER_REQUEST_TOOL,
  },
} as const;

/** Told a DM's turn, where nobody can be asked: a task it opens asks them. */
export const ASKED_IN_TASK = errorResult(agentError("HANDOFF_ASKED_IN_TASK"));

type Hold<Call> = NonNullable<GivingPlace<Call>["holds"]>;

/** A call with the arguments as the model sent them, which are what is allowed. */
export type AskedCall = { call: WerftMcpCall; sent: unknown };

export function handoffConfirmation(store: HandoffConfirmationStore): {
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
    if (awaiting.some((userId) => userId !== asker)) {
      return errorResult(
        agentError("HANDOFF_NOT_THEIRS", {
          fill: {
            act: "allow the first thing written to that agent",
            told: "",
          },
        }),
      );
    }
    if (Object.values(written).some(holdsUnseen)) {
      return errorResult(agentError("TEXT_UNSEEN"));
    }
    const shown = await checkedAside(() => maskForReader(written));
    return JSON.stringify(shown) === JSON.stringify(written)
      ? "ask"
      : errorResult(agentError("TEXT_HIDDEN"));
  };
  return {
    async unasked({ sessionId }, writing) {
      const judged = await judge(sessionId, writing);
      if (judged !== "ask") return judged;
      const asksFirst = errorResult(
        agentError("HANDOFF_ASKS_FIRST", {
          fill: { tool: ASKING[writing.does].tool },
        }),
      );
      if (writing.does !== "split") return asksFirst;
      const text =
        "This session has no such tool, so its work is not split: do it here in one go.";
      return {
        ...asksFirst,
        content: [...asksFirst.content, { type: "text", text }],
      };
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
        : errorResult(agentError("HANDOFF_NOT_ALLOWED"));
    },
  };
}
