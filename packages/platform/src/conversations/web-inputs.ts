import {
  type AgentStatus,
  type AuthorizationAction,
  type AuthorizationDecision,
  type AuthorizationReason,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationId,
  type ConversationInputId,
  type ConversationKind,
  type ConversationRollout,
  type ConversationTopicId,
  type ConversationTurnDecision,
  type ConversationTurnId,
  clientMessageIdSchema,
  conversationDecisionTools,
  storesAsSent,
  type UserId,
  type WebSessionId,
} from "@werft-ai/contracts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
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
  | { kind: "team"; managingTeamId: string }
  | { kind: "channel"; teamId: string; channelId: string };

/**
 * What a web input's turn may decide: what its person's may in Slack, in
 * their DM and in their team's talk alike.
 */
export const WEB_INPUT_TURN_DECISIONS: readonly ConversationTurnDecision[] =
  conversationDecisionTools("user", "dm");

/** A web input taken, to become a turn of its topic. */
export type WebInputTurnRequest = {
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  conversationKind: ConversationKind;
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
  // The team's talk is not open to who wrote it (any more).
  | { outcome: "talk_closed" }
  // Not the agent's DM or team talk, or the topic not the conversation's.
  | { outcome: "unknown_conversation" }
  | { outcome: "unknown_input" }
  // Paused or archived.
  | { outcome: "agent_inactive" }
  // The agent's one-to-one conversations are off.
  | { outcome: "dm_off" }
  | { outcome: "rollout_off" }
  | { outcome: "no_active_release" }
  | { outcome: "connection_unavailable" }
  | { outcome: "too_long" };

/**
 * Why a web input's turn does not start, the first that holds in this order
 * the one given: the agent deleted, archived, paused, its one-to-one
 * conversations off, its switch not on, no active release, its connection
 * gone or a runtime this build does not run, the text past a turn's input.
 */
export const WEB_INPUT_TURN_REFUSAL_ORDER = [
  "unknown_agent",
  "archived",
  "paused",
  "dm_off",
  "rollout_off",
  "no_active_release",
  "connection_unavailable",
  "too_long",
] as const;

export type WebInputTurnRefusal = (typeof WEB_INPUT_TURN_REFUSAL_ORDER)[number];

/** What a web input's turn start knows of its agent, release and text. */
export type WebInputTurnStanding = {
  /** Null once the agent is deleted. */
  agent: {
    status: AgentStatus;
    rollout: ConversationRollout;
    /** Of a team's talk, true: the setting is no word on it. */
    dmEnabled: boolean;
  } | null;
  release: boolean;
  /** The release's connection is there, and this build runs its runtime. */
  connection: boolean;
  tooLong: boolean;
};

/** The first refusal by `WEB_INPUT_TURN_REFUSAL_ORDER`, or null for none. */
export function webInputTurnRefusal(
  standing: WebInputTurnStanding,
): WebInputTurnRefusal | null {
  const { agent } = standing;
  const holds: Record<WebInputTurnRefusal, boolean> = {
    unknown_agent: agent === null,
    archived: agent?.status === "archived",
    paused: agent?.status === "paused",
    dm_off: agent !== null && !agent.dmEnabled,
    rollout_off: agent !== null && agent.rollout !== "on",
    no_active_release: !standing.release,
    connection_unavailable: !standing.connection,
    too_long: standing.tooLong,
  };
  return WEB_INPUT_TURN_REFUSAL_ORDER.find((cause) => holds[cause]) ?? null;
}

/** A refusal as the start answers it: archived and paused are inactive both. */
export function webInputTurnRefused(
  refusal: WebInputTurnRefusal,
): Exclude<WebInputTurnStart, { outcome: "queued" }> {
  return {
    outcome:
      refusal === "archived" || refusal === "paused"
        ? "agent_inactive"
        : refusal,
  };
}

/** Starts a web input's turn; one input has one turn however often asked. */
export type WebInputTurns = {
  start(request: WebInputTurnRequest): Promise<WebInputTurnStart>;
};

/** A web input's try, as its next try is written from it. */
export type WebInputTurnRetryRequest = WebInputTurnRequest & {
  /** The attempt of the try it follows. */
  attempt: number;
};

/** Where a web input's next try is written from. */
export interface WebInputTurnRetryRequests {
  /**
   * The input of the turn's try, its text as the person wrote it: null when
   * its text is gone; `moved` when the try is not the input's newest, a next
   * one written already; `off` when the agent's rollout is no longer on.
   */
  webRequestOf(
    turnId: ConversationTurnId,
  ): Promise<WebInputTurnRetryRequest | "moved" | "off" | null>;
  /**
   * The input of a try its writer never queued, under the try's own attempt:
   * null when its text is gone, `off` when the agent's rollout is not on.
   * Whether the try may be queued again is the start's to judge.
   */
  webRequeueOf(
    turnId: ConversationTurnId,
  ): Promise<WebInputTurnRetryRequest | "off" | null>;
}

/**
 * Why a turn's next try was not written, of who asked for it: judged before
 * the try as their message was when it came.
 */
export type RequesterRefusal =
  // They may not ask for it now.
  | "requester_not_allowed"
  // Whether they may could not be told now: asked again on a later pass.
  | "requester_unconfirmed";

/** The policy's reasons that say no more than that it could not tell. */
const UNCONFIRMED_REASONS: ReadonlySet<unknown> = new Set<AuthorizationReason>([
  "error",
  "slack_account_unconfirmed",
  "slack_account_unreadable",
]);

/** What a decision that was no allow says of who asked. */
export const requesterRefusalOf = (reason: unknown): RequesterRefusal =>
  UNCONFIRMED_REASONS.has(reason)
    ? "requester_unconfirmed"
    : "requester_not_allowed";

/** What starting a web input's next try did. */
export type WebInputTurnRetryStart =
  | WebInputTurnStart
  | { outcome: RequesterRefusal }
  // The try kept no text to try again with.
  | { outcome: "input_gone" };

export type ReceiveWebInput = {
  grant: ConversationPostGrant | null;
  workspaceId: string;
  agentId: string;
  /** The signed-in person; the server's record, never the client's word. */
  requesterUserId: UserId;
  /** The sign-in it was written in; null when the caller names none. */
  webSessionId: WebSessionId | null;
  place: WebInputPlace;
  /** Null opens a new topic. */
  topicId: ConversationTopicId | null;
  clientMessageId: string;
  /** Names the files too. */
  body: string;
  fileIds?: readonly string[];
  timeZone?: string;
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
        | "topic_not_found"
        | "file_unavailable"
        // A DM to an agent whose one-to-one conversations are off: not kept,
        // so turning them on again answers nothing written meanwhile.
        | "dm_off";
    }
  | { outcome: "invalid"; field: "client_message_id" | "body" };

/**
 * The checks `receive` makes of the message itself, for a caller to make
 * before it writes any row of its own.
 */
export function invalidWebInputField(
  input: Pick<ReceiveWebInput, "clientMessageId" | "body">,
): "client_message_id" | "body" | null {
  if (!clientMessageIdSchema.safeParse(input.clientMessageId).success) {
    return "client_message_id";
  }
  // Longer than a turn's input could never be answered: not kept either.
  if (
    input.body.length === 0 ||
    input.body.length > CONVERSATION_TURN_TEXT_MAX ||
    !storesAsSent(input.body)
  ) {
    return "body";
  }
  return null;
}

export function createWebInputService(deps: {
  conversations: Pick<ConversationStore, "findOrCreateConversation">;
  inputs: ConversationInputStore;
  turns: WebInputTurns;
  agents: Pick<AgentStore, "get">;
}) {
  async function receive(
    input: ReceiveWebInput,
  ): Promise<ReceiveWebInputResult> {
    const field = invalidWebInputField(input);
    if (field !== null) return { outcome: "invalid", field };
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
    const conversation = await deps.conversations.findOrCreateConversation({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      ...(place.kind === "dm"
        ? { kind: "dm", personUserId: input.requesterUserId }
        : place),
    });
    if (
      input.grant.conversationId.toLowerCase() !== conversation.id.toLowerCase()
    ) {
      return { outcome: "refused", reason: "not_allowed" };
    }
    // After the grant's conversation is matched, so one granted another
    // conversation learns nothing of this agent. Read without a lock: a
    // turn-off after this is caught where the turn is written. An agent gone
    // is the turn start's to refuse.
    if (place.kind === "dm") {
      const record = await deps.agents.get(input.workspaceId, input.agentId);
      if (record !== null && !record.agent.dm_enabled) {
        return { outcome: "refused", reason: "dm_off" };
      }
    }
    const taken = await deps.inputs.takeWebInput({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      requesterUserId: input.requesterUserId,
      webSessionId: input.webSessionId,
      conversationId: conversation.id,
      topicId: input.topicId,
      clientMessageId: clientMessageIdSchema.parse(input.clientMessageId),
      body: input.body,
      ...(input.fileIds === undefined ? {} : { fileIds: input.fileIds }),
      ...(input.timeZone && { timeZone: input.timeZone }),
    });
    switch (taken.outcome) {
      case "taken":
      case "replayed": {
        const turn = await deps.turns.start({
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          conversationId: conversation.id,
          conversationKind: place.kind,
          topicId: taken.receipt.topicId,
          inputId: taken.receipt.inputId,
          requesterUserId: input.requesterUserId,
          text: input.body,
        });
        return { ...taken, turn };
      }
      case "body_mismatch":
      case "topic_mismatch":
        return { outcome: "conflict" };
      case "not_member":
      case "unlinked":
      case "topic_not_found":
      case "file_unavailable":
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
