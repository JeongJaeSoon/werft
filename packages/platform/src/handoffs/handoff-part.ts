import {
  CONFIRMED_ANSWER_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
  type HandoffState,
} from "@werft-ai/contracts";
import { z } from "zod";
import {
  type WerftMcpCall,
  type WerftMcpPart,
  type WerftMcpTool,
  type WerftMcpToolResult,
  werftTool,
} from "../extensions/index.ts";
import type { SessionPlaceObserver } from "../sessions/ports/session-place-observer.ts";
import {
  askedInputs,
  type GivingDeps,
  type GivingPlace,
  givingTools,
  handoffWriting,
  noTurn,
  refused,
  said,
  writingOf,
} from "./giving-tools.ts";
import { type AskedCall, handoffConfirmation } from "./handoff-confirmation.ts";
import { ASK_GIVER_TOOL, DECLINE_HANDOFF_TOOL } from "./handoff-tool-names.ts";
import type { HandoffCallStore } from "./ports/handoff-calls.ts";
import type { HandoffConfirmationStore } from "./ports/handoff-confirmations.ts";
import type { HandoffStore } from "./ports/handoff-store.ts";

/**
 * The tools of a session: those its agent hands work to another agent with,
 * and those the other one writes back with.
 */
export function handoffPart(deps: {
  store: HandoffCallStore &
    HandoffConfirmationStore &
    GivingDeps["store"] &
    Pick<HandoffStore, "ask" | "decline">;
  agents: GivingDeps["agents"];
  place: SessionPlaceObserver;
}): WerftMcpPart {
  const { store } = deps;
  const holds = handoffConfirmation(store);
  const place: GivingPlace<WerftMcpCall> = {
    async turnOf(call, use) {
      if (use === "hand") {
        await deps.place.observe(
          { sessionId: call.sessionId },
          { asked: [], staleOnly: true },
        );
      }
      return store.callingTurn(call);
    },
    givenBy: ({ sessionId }, id) => store.givenBy({ sessionId }, id),
    requestIdOf: ({ requestId }) => requestId,
    holds: holds.unasked,
  };
  const giving = givingTools(deps, place);
  const asked = givingTools<AskedCall>(deps, {
    turnOf: ({ call }, use) => place.turnOf(call, use),
    givenBy: ({ call }, id) => place.givenBy(call, id),
    requestIdOf: ({ call }) => place.requestIdOf(call),
    holds: holds.asked,
  });

  /** What the agent that was handed the work writes to the one that did. */
  const writeBack = (
    does: "ask" | "decline",
    told: (state: HandoffState) => string,
  ) =>
    async function write(
      text: string,
      call: WerftMcpCall,
    ): Promise<WerftMcpToolResult> {
      const turn = await store.callingTurn(call);
      if (turn === null) return noTurn();
      const written = await store[does](
        turn.sessionId,
        writingOf(text, String(turn.sequence)),
      );
      return written.outcome === "written"
        ? said(told(written.state))
        : refused(
            "Not sent: you asked something already and its answer has not come, or this work is over. End the turn.",
          );
    };
  const ask = writeBack("ask", (state) =>
    state === "held"
      ? "Sent, but the two of you have gone back and forth without getting further, so a person has to write to that agent first. End the turn; the answer starts a new one."
      : "Sent. End the turn now: the answer starts a new one here.",
  );
  const decline = writeBack(
    "decline",
    () => "Sent. This work is over: end the turn.",
  );

  const askGiver = werftTool({
    name: ASK_GIVER_TOOL,
    description:
      "Asks the agent that handed you this work something you need to know to do it. Ask all you need at once, then end the turn: its answer starts a new one here. Do not ask for an approval, which only a person gives. Do not ask what you can find out yourself.",
    input: z.strictObject({ question: handoffWriting }),
    call: ({ question }, call) => ask(question, call),
  });

  const declineWork = werftTool({
    name: DECLINE_HANDOFF_TOOL,
    description:
      "Tells the agent that handed you this work that you cannot do it, and ends the work. Say why and what you found, so that it can go another way. When you did part of it, answer with that in your last message instead.",
    input: z.strictObject({ reason: handoffWriting }),
    call: ({ reason }, call) => decline(reason, call),
  });

  const handed = ({ sessionId }: WerftMcpCall) => store.isHanded(sessionId);
  const notHanded = async (call: WerftMcpCall) => !(await handed(call));

  /** One of the tools as its person is asked about each call of it. */
  const askedFirst = (
    does: "handOff" | "answer",
    name: string,
  ): WerftMcpTool => ({
    name,
    description: `Does what \`${giving[does].name}\` does once the person who asked allows it, who is shown the agent and the text. Call it only when \`${giving[does].name}\` told you to, with the same arguments. When they deny it or nobody answers, nothing was sent: do what you can yourself and say in your reply what is left.`,
    inputSchema: askedInputs[does],
    writes: true,
    availableTo: async (call) =>
      (await notHanded(call)) && (await store.mayAsk(call.sessionId)),
    asksPerson: async () => true,
    call: (sent, call) => asked[does].call(sent, { call, sent }),
  });
  return {
    tools: [
      { ...giving.listAgents, availableTo: notHanded },
      { ...giving.handOff, writes: true, availableTo: notHanded },
      { ...giving.readHandoffs, availableTo: notHanded },
      { ...giving.answer, writes: true, availableTo: notHanded },
      askedFirst("handOff", CONFIRMED_HAND_OFF_TOOL),
      askedFirst("answer", CONFIRMED_ANSWER_TOOL),
      { ...askGiver, writes: true, availableTo: handed },
      { ...declineWork, writes: true, availableTo: handed },
    ],
  };
}
