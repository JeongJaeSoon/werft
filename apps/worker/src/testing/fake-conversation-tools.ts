import type { ConversationDecision } from "@werft-ai/contracts";
import { ConversationTools } from "../conversation/conversation-tools.ts";
import type {
  ConversationReadCall,
  ConversationTurnSource,
} from "../conversation/turn-source.ts";

type ReadAnswer = Awaited<ReturnType<ConversationTurnSource["readTool"]>>;
type DecisionAnswer = Awaited<
  ReturnType<ConversationTurnSource["decisionTool"]>
>;
type ReadToolName = ConversationReadCall["tool"];

export type FakeConversationTools = ConversationTools & {
  /** What every call answers; a test may swap it. */
  answer: (tool: ReadToolName) => ReadAnswer;
  /** What every decision call answers; accepted unless a test swaps it. */
  decide: (decision: ConversationDecision) => DecisionAnswer;
  /** Each read call; a repository read's with its arguments. */
  calls: {
    turnId: string;
    leaseId: string;
    tool: ReadToolName;
    args?: Record<string, unknown>;
  }[];
  decisions: {
    turnId: string;
    leaseId: string;
    decision: ConversationDecision;
  }[];
};

/** The runtime's tools over a source that answers with `answer` and `decide`, keeping each call. */
export function fakeConversationTools(): FakeConversationTools {
  const tools: FakeConversationTools = Object.assign(
    new ConversationTools({
      async readTool(turn, call): Promise<ReadAnswer> {
        tools.calls.push({
          turnId: turn.turn_id,
          leaseId: turn.lease_id,
          ...call,
        });
        return tools.answer(call.tool);
      },
      async decisionTool(turn, decision): Promise<DecisionAnswer> {
        tools.decisions.push({
          turnId: turn.turn_id,
          leaseId: turn.lease_id,
          decision,
        });
        return tools.decide(decision);
      },
      followUpTool: async () => ({ outcome: "none_set" }),
      waitTool: async () => ({ outcome: "none_set" }),
      scheduledWorkTool: async () => ({ outcome: "stopped" }),
      handoffTool: async () => ({ outcome: "turn_not_held" }),
    }),
    {
      answer: (tool: ReadToolName): ReadAnswer => ({
        outcome: "read",
        text: JSON.stringify({ read: tool }),
      }),
      decide: (): DecisionAnswer => ({ outcome: "accepted" }),
      calls: [],
      decisions: [],
    },
  );
  return tools;
}
