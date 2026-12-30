import type { ConversationHandoffTool } from "@werft-ai/contracts";
import { stopWorkTool, turnToolOf } from "../extensions/index.ts";
import { scheduledWorkTool } from "../routines/index.ts";

const unanswered = () => Promise.reject(new Error("only its definition"));

/**
 * What only a turn that a person's message asked for carries: the tools that
 * change or stop something for them. A turn that anything else began is given
 * none, so that nothing it reads has it try.
 */
export const personTurnToolDefinitions = (): ConversationHandoffTool[] => [
  turnToolOf(scheduledWorkTool("conversation", unanswered)),
  turnToolOf(stopWorkTool("conversation", unanswered)),
];
