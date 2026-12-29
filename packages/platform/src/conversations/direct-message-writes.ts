import {
  type ConversationInputId,
  type ConversationTurnId,
  type DmNotStartedReason,
  type MoveDmMessageRequest,
  type MoveDmMessageResponse,
  type PostDmMessageRequest,
  type PostDmMessageResponse,
  parseUserId,
  type ResendDmMirrorResponse,
  type StartDmTaskDraftRequest,
  type StartDmTaskDraftResponse,
  scopesForRole,
  textWithFileNames,
  type WebSessionId,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AgentUsageReader,
  type AuthorizationPolicy,
  agentPrivateError,
  type Caller,
  callerFor,
  decideReach,
  NOT_FOUND,
  permitted,
  requireAllowed,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentRecord, AgentStore } from "../agents/ports/agent-store.ts";
import {
  agentBudgetZeroError,
  fileUnavailable,
  type MessageFileStore,
} from "../sessions/index.ts";
import type { DmMoves } from "./dm-moves.ts";
import type { ConversationInputStore } from "./ports/conversation-input-store.ts";
import type { ConversationStore } from "./ports/conversation-store.ts";
import type { DirectMessageReadStore } from "./ports/direct-message-read-store.ts";
import {
  type ConversationPostGrant,
  createWebInputService,
  invalidWebInputField,
  type RequesterRefusal,
  requesterRefusalOf,
  type WebInputTurnRequest,
  type WebInputTurnStart,
  type WebInputTurns,
} from "./web-inputs.ts";
import type { WebTaskDraftStart } from "./web-task-drafts.ts";

// An existing code with its reason, not a new one: a new error code value
// reaches the worker protocol's compatibility list.
const dmOff = () =>
  new SessionServiceError(
    "AGENT_NOT_RUNNABLE",
    "This agent is not taking one-to-one conversations",
    undefined,
    { reason_code: "dm_off" },
  );

function notStarted(
  turn: WebInputTurnStart,
  record: AgentRecord,
): { reason: Exclude<DmNotStartedReason, "can_start"> } | null {
  const reason = ((): Exclude<DmNotStartedReason, "can_start"> | null => {
    switch (turn.outcome) {
      case "queued":
      case "duplicate":
        return null;
      case "unknown_agent":
        return "agent_deleted";
      case "agent_inactive":
        return record.agent.status === "archived"
          ? "agent_archived"
          : "agent_paused";
      case "rollout_off":
        return "rollout_not_on";
      case "no_active_release":
        return "no_active_settings";
      case "dm_off":
      case "connection_unavailable":
      case "too_long":
        return turn.outcome;
      case "unknown_conversation":
      case "unknown_input":
        throw new Error(`a taken input's turn start found ${turn.outcome}`);
    }
  })();
  return reason === null ? null : { reason };
}

type DmAgentReads = {
  agents: Pick<AgentStore, "get">;
  usage: { usageOf: AgentUsageReader };
};

/** The agent as its person's DM reaches it: null when it is not theirs to use. */
async function dmReach(
  deps: DmAgentReads,
  workspaceId: string,
  agentId: string,
  person: { id: string; role: WorkspaceRole },
) {
  const { relation } = await deps.usage.usageOf(workspaceId, agentId, {
    userId: person.id,
    role: person.role,
    keyAgentId: null,
  });
  const record =
    relation === null ? null : await deps.agents.get(workspaceId, agentId);
  const reach = decideReach({
    relation,
    place: "dm",
    act: "continue",
    dm: { own: true, enabled: record?.agent.dm_enabled === true },
  });
  return { record, reach };
}

/**
 * The person who wrote a web message as they are now, by the rules it was
 * taken by, or why they may not write it any more. A DM turned off since says
 * nothing of them: what is done for the message refuses it.
 */
export type DmRequester = (
  request: Pick<
    WebInputTurnRequest,
    "workspaceId" | "agentId" | "conversationId" | "requesterUserId"
  > & {
    /**
     * Their own sign-in the message was written in: what is done for it is
     * theirs in person, as what the console starts for them is. That stays so
     * once the sign-in has ended; the person is judged as they are now.
     */
    webSessionId?: WebSessionId | null;
  },
) => Promise<Caller | RequesterRefusal>;

export function createDmRequester(
  deps: DmAgentReads & {
    authorization: AuthorizationPolicy;
    /** The person's role in the workspace now; null once they have none. */
    roleOf(userId: string, workspaceId: string): Promise<WorkspaceRole | null>;
  },
): DmRequester {
  return async ({
    workspaceId,
    agentId,
    conversationId,
    requesterUserId,
    webSessionId,
  }) => {
    const role = await deps.roleOf(requesterUserId, workspaceId);
    if (role === null) return "requester_not_allowed";
    const { reach } = await dmReach(deps, workspaceId, agentId, {
      id: requesterUserId,
      role,
    });
    if (!reach.allowed && reach.reason !== "dm_off") {
      return "requester_not_allowed";
    }
    const caller = callerFor(
      {
        kind: "user",
        id: requesterUserId,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      crypto.randomUUID(),
      undefined,
      webSessionId ?? undefined,
    );
    try {
      await requireAllowed(deps.authorization, caller, "conversation.post", {
        kind: "conversation",
        id: conversationId,
      });
      return caller;
    } catch (error) {
      if (
        !(error instanceof SessionServiceError) ||
        (error.code !== "NOT_FOUND" && error.code !== "FORBIDDEN")
      ) {
        throw error;
      }
      return requesterRefusalOf(
        (error.details as { reason_code?: unknown } | undefined)?.reason_code,
      );
    }
  };
}

/** Why the person may not write the message now; null when they may. */
export function createDmRequesterCheck(
  deps: Parameters<typeof createDmRequester>[0],
): (request: WebInputTurnRequest) => Promise<RequesterRefusal | null> {
  const requester = createDmRequester(deps);
  return async (request) => {
    const now = await requester(request);
    return typeof now === "string" ? now : null;
  };
}

/**
 * The signed-in person's own messages to an agent in their DM. No key writes
 * one. Who may not use the agent is refused before a conversation row is
 * made: as an agent never there when they may not see it either, so a hidden
 * agent is not told apart from a missing one.
 */
export function createDirectMessageWriteService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  usage: { usageOf: AgentUsageReader };
  conversations: Pick<ConversationStore, "findOrCreateConversation">;
  dms: Pick<DirectMessageReadStore, "dmConversation">;
  inputs: ConversationInputStore;
  files: Pick<MessageFileStore, "namesOf">;
  turns: WebInputTurns;
  moves: DmMoves;
  drafts: { start: WebTaskDraftStart };
}) {
  const { authorization } = deps;
  const web = createWebInputService({
    conversations: deps.conversations,
    inputs: deps.inputs,
    turns: deps.turns,
    agents: deps.agents,
  });

  async function person(caller: Caller) {
    const principal = caller.subject.principal;
    if (principal?.kind !== "user") {
      // The policy refuses every key a conversation, and records it.
      await requirePermitted(authorization, caller, "conversation.post", {
        kind: "conversation",
        id: null,
      });
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person writes in their DMs",
      );
    }
    return principal;
  }

  async function grantOn(
    caller: Caller,
    conversationId: ConversationPostGrant["conversationId"],
  ): Promise<ConversationPostGrant> {
    const decision = await requireAllowed(
      authorization,
      caller,
      "conversation.post",
      { kind: "conversation", id: conversationId },
    );
    return { action: "conversation.post", conversationId, decision };
  }

  /** The agent, for a person whose DM with it takes what they write now. */
  async function reached(
    caller: Caller,
    agentId: string,
    principal: Parameters<typeof dmReach>[3],
  ): Promise<AgentRecord> {
    const { record, reach } = await dmReach(
      deps,
      caller.ownerId,
      agentId,
      principal,
    );
    if (!reach.allowed && reach.reason !== "dm_off") {
      const sees = await permitted(authorization, caller, "agent.read", {
        kind: "agent",
        id: agentId,
      });
      throw sees ? agentPrivateError() : NOT_FOUND();
    }
    if (record === null) throw NOT_FOUND();
    if (!reach.allowed) throw dmOff();
    return record;
  }

  return {
    /** `body` is read once the caller is a person. */
    async post(
      caller: Caller,
      agentId: string,
      body: () => Promise<PostDmMessageRequest>,
      timeZone?: string,
    ): Promise<PostDmMessageResponse> {
      const principal = await person(caller);
      const request = await body();
      const workspaceId = caller.ownerId;
      const fileIds = request.file_ids ?? [];
      const names =
        fileIds.length === 0
          ? []
          : await deps.files.namesOf(
              { workspaceId, userId: principal.id },
              fileIds,
            );
      if (names === null) throw fileUnavailable();
      const text = textWithFileNames(request.body, names);
      // The receipt's own checks, before a conversation row is made for it.
      const invalid = invalidWebInputField({
        clientMessageId: request.client_message_id,
        body: text,
      });
      if (invalid !== null) {
        throw new SessionServiceError("BAD_REQUEST", `Invalid ${invalid}`);
      }
      // Before the row: refused, nothing is kept, the conversation included.
      const record = await reached(caller, agentId, principal);
      // A budget lowered to 0 after this read is refused at the turn's call.
      if (record.agent.awaiting_budget) throw agentBudgetZeroError();
      const conversation = await deps.conversations.findOrCreateConversation({
        kind: "dm",
        workspaceId,
        agentId,
        personUserId: principal.id,
      });
      const received = await web.receive({
        grant: await grantOn(caller, conversation.id),
        workspaceId,
        agentId,
        requesterUserId: parseUserId(principal.id),
        webSessionId: caller.actor?.webSessionId ?? null,
        place: { kind: "dm" },
        topicId: request.topic_id,
        clientMessageId: request.client_message_id,
        body: text,
        fileIds,
        ...(timeZone && { timeZone }),
      });
      switch (received.outcome) {
        case "taken":
        case "replayed": {
          const { receipt } = received;
          const refused = notStarted(received.turn, record);
          if (refused !== null) {
            // The answer stands without it: a read then judges the message
            // from the agent as it is, as one kept before this was.
            await deps.inputs
              .keepNotStarted({
                workspaceId,
                inputId: receipt.inputId,
                reason: refused.reason,
              })
              .catch(() => undefined);
          }
          return {
            id: receipt.inputId,
            topic_id: receipt.topicId,
            seq: receipt.seq,
            mirror: receipt.slackMirror,
            not_started: refused,
          };
        }
        case "conflict":
          throw new SessionServiceError(
            "IDEMPOTENCY_CONFLICT",
            "This client_message_id was sent before with another body, file_ids or topic_id",
          );
        case "invalid":
          throw new SessionServiceError(
            "BAD_REQUEST",
            `Invalid ${received.field}`,
          );
        case "refused":
          switch (received.reason) {
            case "dm_off":
              throw dmOff();
            case "topic_not_found":
              throw NOT_FOUND();
            case "file_unavailable":
              throw fileUnavailable();
            case "not_allowed":
            case "not_member":
            case "unlinked":
              throw new SessionServiceError(
                "FORBIDDEN",
                "This message may not be sent",
              );
          }
      }
    },

    /**
     * Moves the person's own message of the talk to a thread, to a new one, or
     * back to the talk. `body` is read once the caller is a person.
     */
    async move(
      caller: Caller,
      agentId: string,
      messageId: ConversationInputId,
      body: () => Promise<MoveDmMessageRequest>,
    ): Promise<MoveDmMessageResponse> {
      const principal = await person(caller);
      const request = await body();
      const record = await reached(caller, agentId, principal);
      if (request.to.kind !== "talk" && record.agent.awaiting_budget) {
        throw agentBudgetZeroError();
      }
      const workspaceId = caller.ownerId;
      const conversationId = await deps.dms.dmConversation({
        workspaceId,
        agentId,
        personUserId: principal.id,
      });
      if (conversationId === null) throw NOT_FOUND();
      await grantOn(caller, conversationId);
      return deps.moves.move(
        caller,
        {
          workspaceId,
          agentId,
          conversationId,
          userId: parseUserId(principal.id),
          releaseId: record.active_settings?.id ?? null,
        },
        messageId,
        request,
      );
    },

    /** "다시 보내기" on the person's own `unconfirmed` web message. */
    async resendMirror(
      caller: Caller,
      agentId: string,
      messageId: ConversationInputId,
    ): Promise<ResendDmMirrorResponse> {
      const principal = await person(caller);
      const conversationId = await deps.dms.dmConversation({
        workspaceId: caller.ownerId,
        agentId,
        personUserId: principal.id,
      });
      if (conversationId === null) throw NOT_FOUND();
      const resent = await web.resendMirror({
        grant: await grantOn(caller, conversationId),
        workspaceId: caller.ownerId,
        agentId,
        requesterUserId: principal.id,
        inputId: messageId,
      });
      switch (resent.outcome) {
        case "enqueued":
          return { mirror: "pending" };
        case "not_unconfirmed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "This message's Slack mirror is not unconfirmed",
            undefined,
            { reason_code: "not_unconfirmed" },
          );
        case "refused":
          throw resent.reason === "not_found"
            ? NOT_FOUND()
            : new SessionServiceError(
                "FORBIDDEN",
                "This message may not be sent again",
              );
      }
    },

    /**
     * [시작] on the draft of a task: its session is given `text` as it is.
     * Whether the person may start one is judged as it opens.
     */
    async startTaskDraft(
      caller: Caller,
      agentId: string,
      turnId: ConversationTurnId,
      body: () => Promise<StartDmTaskDraftRequest>,
    ): Promise<StartDmTaskDraftResponse> {
      const principal = await person(caller);
      const { draft, text } = await body();
      const conversationId = await deps.dms.dmConversation({
        workspaceId: caller.ownerId,
        agentId,
        personUserId: principal.id,
      });
      if (conversationId === null) throw NOT_FOUND();
      await grantOn(caller, conversationId);
      const outcome = await deps.drafts.start({
        workspaceId: caller.ownerId,
        agentId,
        conversationId,
        requesterUserId: principal.id,
        turnId,
        draft,
        text,
      });
      if (outcome === "not_found") throw NOT_FOUND();
      if (outcome === "conflict") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "This draft is not the one shown, or can no longer be started",
          undefined,
          { reason_code: "task_draft_changed" },
        );
      }
      return { state: "accepted" };
    },
  };
}

export type DirectMessageWriteService = ReturnType<
  typeof createDirectMessageWriteService
>;
