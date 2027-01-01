import type { ConversationHandoffTool } from "@werft-ai/contracts";
import { stopWorkTool, turnToolOf } from "../extensions/index.ts";
import { scheduledWorkTool, talkWorkTool } from "../routines/index.ts";

const unanswered = () => Promise.reject(new Error("only its definition"));

/**
 * What only a turn that a person's message asked for carries: the tools that
 * change or stop something for them. A turn that anything else began is given
 * none, so that nothing it reads has it try. `newWork`: in a one-to-one talk
 * with an agent that is not the assistant, which has its own way to new work at
 * a set time, as a channel has.
 */
export const personTurnToolDefinitions = (
  newWork: boolean,
): ConversationHandoffTool[] => [
  turnToolOf(
    newWork
      ? talkWorkTool(unanswered)
      : scheduledWorkTool("conversation", unanswered),
  ),
  turnToolOf(stopWorkTool("conversation", unanswered)),
];
