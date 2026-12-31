import {
  CONFIRMED_ANSWER_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
  type HandoffState,
  type SessionId,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { CheckedForWorkspace } from "@werft-ai/system";
import { z } from "zod";
import {
  errorResult,
  type WerftMcpCall,
  type WerftMcpPart,
  type WerftMcpTool,
  type WerftMcpToolResult,
  werftTool,
} from "../extensions/index.ts";
import { UPDATE_NOT_SAVED } from "../memory/index.ts";
import type { SessionPlaceObserver } from "../sessions/ports/session-place-observer.ts";
import type { WorkReadStore } from "../sessions/ports/work-store.ts";
import {
  askedInputs,
  type GivingDeps,
  type GivingPlace,
  givingTools,
  handoffWriting,
  maskedIn,
  noTurn,
  said,
  showsOthersWork,
  writingOf,
} from "./giving-tools.ts";
import { type AskedCall, handoffConfirmation } from "./handoff-confirmation.ts";
import { ASK_GIVER_TOOL, DECLINE_HANDOFF_TOOL } from "./handoff-tool-names.ts";
import type { HandoffCallStore } from "./ports/handoff-calls.ts";
import type { HandoffConfirmationStore } from "./ports/handoff-confirmations.ts";
import type { HandoffStore } from "./ports/handoff-store.ts";

/**
 * Whether a session may hand work on at all, asked before anything of a call
 * is judged. Work handed on goes one step, and what a session attached to a
 * thread works with stays between it and its person.
 */
export const mayHandWorkOn = async (
  store: Pick<HandoffCallStore, "isHanded" | "isThreadAttached">,
  sessionId: string,
): Promise<boolean> =>
  !(await store.isHanded(sessionId)) &&
  !(await store.isThreadAttached(sessionId));

const NOT_FROM_HERE =
  "Work cannot be handed to another agent from this session. When the work needs another agent, say so here, and that the person can ask for it in the thread the request came from.";

/**
 * The tools of a session: those its agent hands work to another agent with,
 * and those the other one writes back with.
 */
export function handoffPart(deps: {
  store: HandoffCallStore &
    HandoffConfirmationStore &
    GivingDeps["store"] &
    Pick<HandoffStore, "ask" | "decline" | "readersOf">;
  agents: GivingDeps["agents"];
  place: SessionPlaceObserver;
  checked?: CheckedForWorkspace;
  updateNotSaved: WorkReadStore["updateNotSaved"];
}): WerftMcpPart {
  const { store } = deps;
  const holds = handoffConfirmation(store, deps.checked);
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
    async givenBy({ sessionId }, id) {
      const given = await store.givenBy({ sessionId }, id);
      if (!showsOthersWork(given, id)) return given;
      await deps.place.observe({ sessionId }, { asked: [], staleOnly: false });
      if ((await store.readersOf(sessionId as SessionId)) !== "company") {
        return given.map((one) => ({ ...one, wordWithheld: true }));
      }
      await store.toldOf(
        { sessionId },
        given.map((one) => one.id),
      );
      return given;
    },
    requestIdOf: ({ requestId }) => requestId,
    memoryNote: async (call) =>
      (await deps.updateNotSaved(call)) ? UPDATE_NOT_SAVED : null,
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
        await writingOf(
          maskedIn(deps.checked, turn.workspaceId),
          text,
          String(turn.sequence),
        ),
      );
      return written.outcome === "written"
        ? said(told(written.state))
        : errorResult(agentError("HANDOFF_NOT_OPEN"));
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
  const gives = ({ sessionId }: WerftMcpCall) =>
    mayHandWorkOn(store, sessionId);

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
      (await gives(call)) && (await store.mayAsk(call.sessionId)),
    asksPerson: async () => true,
    call: (sent, call) => asked[does].call(sent, { call, sent }),
  });
  return {
    instructions: async ({ sessionId }) =>
      (await store.isThreadAttached(sessionId)) ? NOT_FROM_HERE : null,
    tools: [
      { ...giving.listAgents, availableTo: gives },
      { ...giving.handOff, writes: true, availableTo: gives },
      { ...giving.readHandoffs, availableTo: gives },
      { ...giving.answer, writes: true, availableTo: gives },
      askedFirst("handOff", CONFIRMED_HAND_OFF_TOOL),
      askedFirst("answer", CONFIRMED_ANSWER_TOOL),
      { ...askGiver, writes: true, availableTo: handed },
      { ...declineWork, writes: true, availableTo: handed },
    ],
  };
}
