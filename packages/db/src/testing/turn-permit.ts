// Test fixtures only: a running conversation turn with its permit, for a test
// whose subject is the turn's calls and not who asked for it.
import type {
  BudgetRoot,
  ConversationTurnPermitInput,
  ConversationTurnPermitIssue,
} from "@werft-ai/platform";
import {
  insertTurnPermitIn,
  shareAgentRow,
  turnScopeIn,
} from "../conversations/conversation-call-store.ts";
import type { Database } from "../queries.ts";
import { conversationTurns } from "../schema.ts";

const OPERATOR: BudgetRoot = {
  kind: "key",
  keyKind: "operator",
  createdByUserId: null,
};

/** Of `root`, refused where every turn's writer refuses one. */
export const issueTurnPermit = (
  db: Database,
  input: ConversationTurnPermitInput,
  root: BudgetRoot = OPERATOR,
) =>
  db.transaction(async (tx): Promise<ConversationTurnPermitIssue> => {
    const { stopped } = await shareAgentRow(tx, input.agentId);
    const refused = await turnScopeIn(tx, input);
    if (refused !== null) return refused;
    if (stopped) return { outcome: "channel_stopped" };
    await tx.insert(conversationTurns).values({
      id: input.turnId,
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      topicId: input.topicId,
      origin: "m2",
      state: "running",
      requesterKind: root.kind === "user" ? "user" : "operator",
      requesterId: root.kind === "user" ? root.userId : "ops@host",
      releaseId: input.releaseId,
    });
    return insertTurnPermitIn(tx, input, root);
  });
