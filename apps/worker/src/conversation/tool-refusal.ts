import {
  type ConversationToolKind,
  type ConversationToolRefusalRead,
  conversationRefusalError,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";

export type ToolAnswer = { text: string; isError: boolean };

export const failed = (error: AgentError): ToolAnswer => ({
  text: agentErrorJson(error),
  isError: true,
});

/** What the model is told of a call the control host refused. */
export const refusedAnswer = (
  kind: ConversationToolKind,
  answer: ConversationToolRefusalRead | { outcome: "turn_not_held" },
): ToolAnswer =>
  failed(
    answer.outcome === "turn_not_held"
      ? conversationRefusalError(kind, { reason: answer.outcome })
      : (answer.error ?? conversationRefusalError(kind, answer)),
  );
