import type {
  ConversationDeleteReason,
  ConversationHidingResponse,
  HiddenConversationView,
  HideConversationRequest,
  HidingConversationView,
  ListConversationHideRequestsResponse,
  ListHiddenConversationsQuery,
  ListHiddenConversationsResponse,
  PreviewConversationHidingResponse,
  RequestConversationHidingRequest,
  RequestConversationHidingResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type {
  ReauthProof,
  ReauthRefusal,
} from "../access-control/ports/reauth-proof.ts";
import { viewerFor } from "../sessions/index.ts";
import type {
  ConversationHidingStore,
  HiddenChange,
  HiddenConversationRow,
  HidingAct,
  HidingConversation,
  HidingReader,
  HidingRef,
} from "./ports/conversation-hiding-store.ts";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** What a pasted id or link names; null for one that names nothing here. */
export function hidingRefOf(pasted: string): HidingRef | null {
  const text = pasted.trim();
  const message =
    /\/archives\/([A-Z0-9]+)\/p([0-9]{10})([0-9]{6})(?![0-9])/.exec(text);
  if (message) {
    const thread = /[?&]thread_ts=([0-9]{10}\.[0-9]{6})(?![0-9])/.exec(text);
    return {
      by: "slack",
      channelId: message[1] as string,
      ts: `${message[2]}.${message[3]}`,
      threadTs: thread?.[1] ?? null,
    };
  }
  const lower = text.toLowerCase();
  if (/^[0-9a-f]{8}$/.test(lower)) {
    return { by: "session_prefix", prefix: lower };
  }
  const id = UUID.exec(lower)?.[0];
  return id === undefined ? null : { by: "id", id };
}

const conversationView = (
  found: HidingConversation,
): HidingConversationView => ({
  session_id: found.sessionId as HidingConversationView["session_id"],
  topic_id: found.topicId,
  place: {
    kind: found.place.kind,
    channel_id: found.place.channelId,
    thread_ts: found.place.threadTs,
  },
  title: found.title,
  agent_id: found.agentId as HidingConversationView["agent_id"],
  requested_by_user_id:
    found.requestedByUserId as HidingConversationView["requested_by_user_id"],
  last_at: found.lastAt.toISOString(),
  sessions: found.sessions.map((session) => ({
    id: session.id,
    relation: session.relation,
    title: session.title,
    status: session.status,
    agent_id: session.agentId,
    requested_by_user_id: session.requestedByUserId,
    waiting_count: session.waiting,
  })) as HidingConversationView["sessions"],
  in_channel_summary: found.summarized,
  memory_file_count: found.memoryFiles,
  pull_request_urls: found.pullRequests,
});

function hiddenView(
  row: HiddenConversationRow,
  { all }: Pick<HidingReader, "all">,
): HiddenConversationView {
  return {
    id: row.id,
    state: row.state,
    reason: row.reason,
    hidden_at: row.hiddenAt.toISOString(),
    hidden_by_user_id:
      row.hiddenByUserId as HiddenConversationView["hidden_by_user_id"],
    delete_reason: row.deleteReason,
    delete_after: row.deleteAfter?.toISOString() ?? null,
    deleted_at: row.deletedAt?.toISOString() ?? null,
    name_id: row.nameId,
    restorable: row.state === "hidden" && (all || row.conversation !== null),
    conversation: row.conversation && conversationView(row.conversation),
  };
}

const ALREADY_HIDDEN = () =>
  new SessionServiceError(
    "REQUEST_STALE",
    "This conversation is already hidden",
    undefined,
    { reason_code: "already_hidden" },
  );

function settled(change: HiddenChange): void {
  switch (change.outcome) {
    case "done":
      return;
    case "not_found":
      throw NOT_FOUND();
    case "primary_owner_only":
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only the primary owner does this",
        undefined,
        { reason_code: "primary_owner_only" },
      );
    case "wrong_state":
      throw new SessionServiceError(
        "REQUEST_STALE",
        "The state of this hidden conversation does not allow this",
        undefined,
        { reason_code: "wrong_state", state: change.state },
      );
  }
}

/** Hiding conversations and bringing them back, and what people ask of it. */
export function createConversationHidingService(deps: {
  authorization: AuthorizationPolicy;
  store: ConversationHidingStore;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  /** The signed-in person asking, once the policy lets them. */
  async function person(
    caller: Caller,
    action:
      | "conversation.hide"
      | "conversation.hide_request"
      | "conversation.delete",
  ) {
    const workspace = { kind: "workspace", id: caller.ownerId } as const;
    await requirePermitted(authorization, caller, action, workspace);
    const userId = caller.actor?.userId;
    if (!userId) throw NOT_FOUND();
    return {
      workspaceId: caller.ownerId,
      userId,
      ...(await viewerFor(authorization, caller)),
    };
  }

  async function admin(caller: Caller): Promise<HidingReader> {
    return {
      ...(await person(caller, "conversation.hide")),
      all: await wouldAllow(authorization, caller, "conversation.delete", {
        kind: "workspace",
        id: caller.ownerId,
      }),
    };
  }

  const act = async (caller: Caller): Promise<HidingAct> => ({
    ...(await admin(caller)),
    principal: caller,
    receiptId: newId(),
  });

  async function get(
    reader: HidingReader,
    hiddenId: string,
  ): Promise<HiddenConversationView> {
    const row = await store.find({ ...reader, hiddenId });
    if (row === null) throw NOT_FOUND();
    return hiddenView(row, reader);
  }

  return {
    async preview(
      caller: Caller,
      conversation: string,
    ): Promise<PreviewConversationHidingResponse> {
      const reader = await admin(caller);
      const ref = hidingRefOf(conversation);
      const found = ref && (await store.preview({ ...reader, ref }));
      if (found === null || found.outcome === "not_found") throw NOT_FOUND();
      return found.outcome === "hidden"
        ? { state: "hidden", hidden_id: found.hiddenId }
        : {
            state: "shown",
            conversation:
              found.conversation && conversationView(found.conversation),
          };
    },

    async hide(
      caller: Caller,
      request: HideConversationRequest,
    ): Promise<HiddenConversationView> {
      const by = await act(caller);
      let what: Parameters<ConversationHidingStore["hide"]>[0];
      if ("hide_request_id" in request) {
        what = { ...by, requestId: request.hide_request_id };
      } else {
        const ref = hidingRefOf(request.conversation);
        if (ref === null) throw NOT_FOUND();
        const { reason, keep_session_ids: keep } = request;
        what = { ...by, ref, reason, keep };
      }
      const hidden = await store.hide(what);
      if (hidden.outcome === "not_found") throw NOT_FOUND();
      if (hidden.outcome === "already_hidden") throw ALREADY_HIDDEN();
      return get(by, hidden.hiddenId);
    },

    async list(
      caller: Caller,
      { cursor, limit }: ListHiddenConversationsQuery,
    ): Promise<ListHiddenConversationsResponse> {
      const reader = await admin(caller);
      const page = await store.list({ ...reader, cursor, limit });
      return {
        items: page.items.map((row) => hiddenView(row, reader)),
        next_cursor: page.nextCursor,
      };
    },

    async get(
      caller: Caller,
      hiddenId: string,
    ): Promise<HiddenConversationView> {
      return get(await admin(caller), hiddenId);
    },

    async restore(caller: Caller, hiddenId: string): Promise<void> {
      settled(await store.restore({ ...(await act(caller)), hiddenId }));
    },

    /**
     * Books the deletion for the primary owner, who the caller has checked
     * may do it and just proved who they are; answers why the proof no
     * longer holds, null once it is booked.
     */
    async scheduleDeletion(
      caller: Caller,
      input: {
        hiddenId: string;
        reason: ConversationDeleteReason;
        proof: ReauthProof;
      },
    ): Promise<ReauthRefusal | null> {
      const userId = caller.actor?.userId;
      if (!userId) throw NOT_FOUND();
      const change = await store.scheduleDeletion({
        workspaceId: caller.ownerId,
        userId,
        principal: caller,
        receiptId: newId(),
        ...input,
      });
      if (change.outcome === "unproven") return change.refusal;
      settled(change);
      return null;
    },

    async cancelDeletion(caller: Caller, hiddenId: string): Promise<void> {
      const { workspaceId, userId } = await person(
        caller,
        "conversation.delete",
      );
      settled(
        await store.cancelDeletion({
          workspaceId,
          userId,
          hiddenId,
          principal: caller,
          receiptId: newId(),
        }),
      );
    },

    async requests(
      caller: Caller,
    ): Promise<ListConversationHideRequestsResponse> {
      const { workspaceId } = await person(caller, "conversation.hide");
      return {
        items: (await store.requests(workspaceId)).map((row) => ({
          id: row.id,
          requested_by_user_id: row.requestedByUserId,
          requested_at: row.requestedAt.toISOString(),
          reason: row.reason,
        })) as ListConversationHideRequestsResponse["items"],
      };
    },

    async refuse(caller: Caller, requestId: string): Promise<void> {
      const refused = await store.refuse({ ...(await act(caller)), requestId });
      if (refused === null) throw NOT_FOUND();
    },

    async told(
      caller: Caller,
      conversationId: string,
    ): Promise<ConversationHidingResponse> {
      const reader = await person(caller, "conversation.hide_request");
      const told = await store.toldOf({ ...reader, conversationId });
      return {
        may_request: told.mayAsk,
        request: told.request && {
          id: told.request.id,
          requested_at: told.request.requestedAt.toISOString(),
        },
        hidden: told.hidden && {
          hidden_at: told.hidden.hiddenAt.toISOString(),
          requested_at: told.hidden.requestedAt?.toISOString() ?? null,
          restored_by: told.hidden.restoredBy,
        },
      };
    },

    async request(
      caller: Caller,
      {
        conversation_id: conversationId,
        reason,
      }: RequestConversationHidingRequest,
    ): Promise<RequestConversationHidingResponse> {
      const asked = await store.ask({
        ...(await person(caller, "conversation.hide_request")),
        conversationId,
        reason,
        requestId: newId(),
      });
      if (asked === null) throw NOT_FOUND();
      return {
        request: {
          id: asked.id,
          requested_at: asked.requestedAt.toISOString(),
        },
      };
    },

    async withdraw(caller: Caller, requestId: string): Promise<void> {
      const { workspaceId, userId } = await person(
        caller,
        "conversation.hide_request",
      );
      if (!(await store.withdraw({ workspaceId, userId, requestId }))) {
        throw NOT_FOUND();
      }
    },
  };
}

export type ConversationHidingService = ReturnType<
  typeof createConversationHidingService
>;
