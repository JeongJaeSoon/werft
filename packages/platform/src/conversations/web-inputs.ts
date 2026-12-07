import {
  type AuthorizationAction,
  type AuthorizationDecision,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnDecision,
  type ConversationTurnId,
  clientMessageIdSchema,
  type UserId,
} from "@werft-ai/contracts";
import type {
  ConversationInputStore,
  WebInputReceipt,
} from "./ports/conversation-input-store.ts";
import type { ConversationStore } from "./ports/conversation-store.ts";

/**
 * The caller's `conversation.post` decision on this input. The service takes
 * nothing without an allowing one, so a caller cannot skip the check.
 */
export type ConversationPostGrant = {
  action: Extract<AuthorizationAction, "conversation.post">;
  /** The conversation the decision was on; a grant for another is none. */
  conversationId: ConversationId;
  decision: Pick<AuthorizationDecision, "outcome" | "reason_code">;
};

export type WebInputPlace =
  | { kind: "dm" }
  | { kind: "channel"; teamId: string; channelId: string };

/**
 * What a web input's turn may decide: answer or stay quiet. A task asked for
 * from the web has no Slack thread to be bound to yet.
 */
export const WEB_INPUT_TURN_DECISIONS: readonly ConversationTurnDecision[] = [
  "reply",
  "no_reply",
];

/** A web input taken, to become a turn of its topic in the person's DM. */
export type WebInputTurnRequest = {
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  inputId: ConversationInputId;
  /** Who wrote it, signed in: the turn's requester. */
  requesterUserId: UserId;
  /** The input's text: the turn's instruction. */
  text: string;
};

export type WebInputTurnStart =
  | { outcome: "queued"; turnId: ConversationTurnId }
  // The input is a turn already: the request came again.
  | { outcome: "duplicate" }
  | { outcome: "unknown_agent" }
  // Not the agent's DM, or the topic not the conversation's.
  | { outcome: "unknown_conversation" }
  | { outcome: "unknown_input" }
  // Paused or archived.
  | { outcome: "agent_inactive" }
  | { outcome: "rollout_off" }
  | { outcome: "no_active_release" }
  | { outcome: "connection_unavailable" }
  | { outcome: "too_long" };

/** Starts a web input's turn; one input has one turn however often asked. */
export type WebInputTurns = {
  start(request: WebInputTurnRequest): Promise<WebInputTurnStart>;
};

export type ReceiveWebInput = {
  grant: ConversationPostGrant | null;
  workspaceId: string;
  agentId: string;
  /** The signed-in person; the server's record, never the client's word. */
  requesterUserId: UserId;
  place: WebInputPlace;
  /** Null opens a new topic. */
  topicId: ConversationTopicId | null;
  clientMessageId: string;
  body: string;
};

export type ReceiveWebInputResult =
  | {
      outcome: "taken" | "replayed";
      receipt: WebInputReceipt;
      /**
       * What became of its turn. The input is kept whatever it says; a
       * replay asks again, so a start lost or refused before is made once
       * it can be.
       */
      turn: WebInputTurnStart;
    }
  // The same key came with other text: a 409.
  | { outcome: "conflict" }
  | {
      outcome: "refused";
      reason:
        | "not_allowed"
        | "not_member"
        // A channel input needs a Slack account in the channel's team.
        | "unlinked"
        | "topic_not_found";
    }
  | { outcome: "invalid"; field: "client_message_id" | "body" };

export function createWebInputService(deps: {
  conversations: Pick<ConversationStore, "findOrCreateConversation">;
  inputs: ConversationInputStore;
  turns: WebInputTurns;
}) {
  async function receive(
    input: ReceiveWebInput,
  ): Promise<ReceiveWebInputResult> {
    const clientMessageId = clientMessageIdSchema.safeParse(
      input.clientMessageId,
    );
    if (!clientMessageId.success) {
      return { outcome: "invalid", field: "client_message_id" };
    }
    // Longer than a turn's input could never be answered: not kept either.
    if (
      input.body.length === 0 ||
      input.body.length > CONVERSATION_TURN_TEXT_MAX
    ) {
      return { outcome: "invalid", field: "body" };
    }
    if (
      input.grant?.action !== "conversation.post" ||
      input.grant.decision.outcome !== "allow"
    ) {
      return { outcome: "refused", reason: "not_allowed" };
    }
    // A DM conversation names its person, whom the table holds to a member.
    if (
      !(await deps.inputs.isMember(input.workspaceId, input.requesterUserId))
    ) {
      return { outcome: "refused", reason: "not_member" };
    }
    const place = input.place;
    const conversation = await deps.conversations.findOrCreateConversation(
      place.kind === "channel"
        ? {
            kind: "channel",
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            teamId: place.teamId,
            channelId: place.channelId,
          }
        : {
            kind: "dm",
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            personUserId: input.requesterUserId,
          },
    );
    if (
      input.grant.conversationId.toLowerCase() !== conversation.id.toLowerCase()
    ) {
      return { outcome: "refused", reason: "not_allowed" };
    }
    const taken = await deps.inputs.takeWebInput({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      requesterUserId: input.requesterUserId,
      conversationId: conversation.id,
      topicId: input.topicId,
      clientMessageId: clientMessageId.data,
      body: input.body,
    });
    switch (taken.outcome) {
      case "taken":
      case "replayed": {
        const turn = await deps.turns.start({
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          conversationId: conversation.id,
          topicId: taken.receipt.topicId,
          inputId: taken.receipt.inputId,
          requesterUserId: input.requesterUserId,
          text: input.body,
        });
        return { ...taken, turn };
      }
      case "body_mismatch":
        return { outcome: "conflict" };
      case "not_member":
      case "unlinked":
      case "topic_not_found":
        return { outcome: "refused", reason: taken.outcome };
    }
  }

  /** "다시 보내기": a person's own call, never a retry of the server's. */
  async function resendMirror(input: {
    grant: ConversationPostGrant | null;
    workspaceId: string;
    agentId: string;
    requesterUserId: string;
    inputId: ConversationInputId;
  }): Promise<
    | { outcome: "enqueued" }
    | { outcome: "refused"; reason: "not_allowed" | "not_found" }
    | { outcome: "not_unconfirmed" }
  > {
    if (
      input.grant?.action !== "conversation.post" ||
      input.grant.decision.outcome !== "allow"
    ) {
      return { outcome: "refused", reason: "not_allowed" };
    }
    const resent = await deps.inputs.resendMirror({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      requesterUserId: input.requesterUserId,
      conversationId: input.grant.conversationId,
      inputId: input.inputId,
    });
    return resent === "not_found"
      ? { outcome: "refused", reason: "not_found" }
      : { outcome: resent };
  }

  return { receive, resendMirror };
}

export type WebInputService = ReturnType<typeof createWebInputService>;
