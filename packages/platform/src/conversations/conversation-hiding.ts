import {
  type ConversationDeleteReason,
  type ConversationHidingResponse,
  type HiddenConversationView,
  type HideConversationRequest,
  type HidingConversationView,
  type ListConversationHideRequestsResponse,
  type ListHiddenConversationsQuery,
  type ListHiddenConversationsResponse,
  type PreviewConversationHidingResponse,
  type RequestConversationHidingRequest,
  type RequestConversationHidingResponse,
  slackMessageUrl,
} from "@werft-ai/contracts";
import type { CheckedForWorkspace } from "@werft-ai/system";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  routineNameFor,
  SessionServiceError,
  signedInUser,
  wouldAllow,
} from "../access-control/index.ts";
import type {
  ReauthProof,
  ReauthRefusal,
} from "../access-control/ports/reauth-proof.ts";
import {
  type SessionStartChannels,
  startChannelReads,
  viewerFor,
} from "../sessions/index.ts";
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
  { place, ...found }: HidingConversation,
  channelName: string | null,
  routines: HidingConversationView["routines"],
): HidingConversationView => ({
  session_id: found.sessionId as HidingConversationView["session_id"],
  topic_id: found.topicId,
  place: {
    kind: place.kind,
    channel_name: channelName,
    thread_url:
      place.channelId && place.threadTs
        ? slackMessageUrl(place.channelId, place.threadTs)
        : null,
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
    state: session.state,
    agent_id: session.agentId,
    requested_by_user_id: session.requestedByUserId,
    waiting_count: session.waiting,
  })) as HidingConversationView["sessions"],
  in_channel_summary: found.summarized,
  memory_file_count: found.memoryFiles,
  pull_request_urls: found.pullRequests,
  routine_count: found.routines.length,
  routines,
  unsettled_work: found.unsettled,
});

function hiddenView(
  row: HiddenConversationRow,
  { all }: Pick<HidingReader, "all">,
  conversation: HidingConversationView | null,
): HiddenConversationView {
  return {
    id: row.id,
    state: row.state,
    reason: row.reason,
    hidden_at: row.hiddenAt.toISOString(),
    hidden_by_user_id:
      row.hiddenByUserId as HiddenConversationView["hidden_by_user_id"],
    delete_reason: row.deleteReason,
    delete_by_user_id:
      row.deleteByUserId as HiddenConversationView["delete_by_user_id"],
    delete_after: row.deleteAfter?.toISOString() ?? null,
    deleted_at: row.deletedAt?.toISOString() ?? null,
    deletion_released_at: row.deletionReleasedAt?.toISOString() ?? null,
    name_id: row.nameId,
    restorable: row.state === "hidden" && (all || conversation !== null),
    deletion_cancellable: row.callableOff,
    conversation,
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
    case "owner_only":
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an owner of the workspace does this",
        undefined,
        { reason_code: "role" },
      );
    case "scheduled_by_another":
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only the person who scheduled the deletion and the primary owner can cancel it",
        undefined,
        { reason_code: change.outcome },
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
  /** Names a conversation's channel; absent, it has no name. */
  channels?: SessionStartChannels;
  /** By the masking rules of the workspace. */
  checked?: CheckedForWorkspace;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const { startChannelsOf } = startChannelReads(deps.channels);

  /** Each as the caller is shown it. */
  async function viewsOf(
    caller: Caller,
    found: readonly (HidingConversation | null)[],
  ): Promise<(HidingConversationView | null)[]> {
    const channels = await startChannelsOf(
      caller,
      found.map((one) =>
        one?.agentId && one.place.channelId
          ? { agentId: one.agentId, channelId: one.place.channelId }
          : null,
      ),
    );
    const agentsSeen = new Set<string>();
    for (const id of new Set(
      found.flatMap((one) => one?.routines.map((r) => r.agentId) ?? []),
    )) {
      const agent = { kind: "agent", id } as const;
      if (await wouldAllow(authorization, caller, "agent.read", agent)) {
        agentsSeen.add(id);
      }
    }
    const routinesOf = ({ routines }: HidingConversation) =>
      Promise.all(
        routines
          .filter((routine) => agentsSeen.has(routine.agentId))
          .map(async (routine) => ({
            id: routine.id,
            agent_id: routine.agentId,
            name: await routineNameFor(
              deps.checked,
              caller.ownerId,
              routine,
              signedInUser(caller),
            ),
          })),
      ) as Promise<HidingConversationView["routines"]>;
    return Promise.all(
      found.map(
        async (one, index) =>
          one &&
          conversationView(
            one,
            channels[index]?.name ?? null,
            await routinesOf(one),
          ),
      ),
    );
  }

  async function rowViewsOf(
    caller: Caller,
    reader: HidingReader,
    rows: readonly HiddenConversationRow[],
  ): Promise<HiddenConversationView[]> {
    const views = await viewsOf(
      caller,
      rows.map((row) => row.conversation),
    );
    return rows.map((row, index) =>
      hiddenView(row, reader, views[index] ?? null),
    );
  }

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
    const who = await person(caller, "conversation.hide");
    return { ...who, all: await store.isPrimaryOwner(who) };
  }

  const act = async (caller: Caller): Promise<HidingAct> => ({
    ...(await admin(caller)),
    principal: caller,
    receiptId: newId(),
  });

  async function get(
    caller: Caller,
    reader: HidingReader,
    hiddenId: string,
  ): Promise<HiddenConversationView> {
    const row = await store.find({ ...reader, hiddenId });
    const [view] = row ? await rowViewsOf(caller, reader, [row]) : [];
    if (view === undefined) throw NOT_FOUND();
    if (reader.all) return view;
    return {
      ...view,
      primary_owner_told: await store.tellsPrimaryOwner(reader.workspaceId),
    };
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
      if (found.outcome === "hidden") {
        return { state: "hidden", hidden_id: found.hiddenId };
      }
      const [conversationShown = null] = await viewsOf(caller, [
        found.conversation,
      ]);
      return { state: "shown", conversation: conversationShown };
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
      return get(caller, by, hidden.hiddenId);
    },

    async list(
      caller: Caller,
      { cursor, limit }: ListHiddenConversationsQuery,
    ): Promise<ListHiddenConversationsResponse> {
      const reader = await admin(caller);
      const page = await store.list({ ...reader, cursor, limit });
      return {
        items: await rowViewsOf(caller, reader, page.items),
        next_cursor: page.nextCursor,
      };
    },

    async get(
      caller: Caller,
      hiddenId: string,
    ): Promise<HiddenConversationView> {
      return get(caller, await admin(caller), hiddenId);
    },

    async restore(caller: Caller, hiddenId: string): Promise<void> {
      settled(await store.restore({ ...(await act(caller)), hiddenId }));
    },

    /**
     * Books the deletion for an owner, who the caller has checked may do it
     * and just proved who they are; answers why the proof no longer holds,
     * null once it is booked.
     */
    async scheduleDeletion(
      caller: Caller,
      input: {
        hiddenId: string;
        reason: ConversationDeleteReason;
        sessionCount: number;
        proof: ReauthProof;
      },
    ): Promise<ReauthRefusal | null> {
      const userId = caller.actor?.userId;
      if (!userId) throw NOT_FOUND();
      const change = await store.scheduleDeletion({
        workspaceId: caller.ownerId,
        userId,
        ...(await viewerFor(authorization, caller)),
        principal: caller,
        ...input,
      });
      switch (change.outcome) {
        case "sender_changed":
        case "other_account":
        case "already_used":
        case "method_unconfirmed":
          return change.outcome;
        case "sessions_changed":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "Other sessions are hidden with this conversation now",
            undefined,
            { reason_code: change.outcome },
          );
        default:
          settled(change);
          return null;
      }
    },

    async cancelDeletion(caller: Caller, hiddenId: string): Promise<void> {
      settled(
        await store.cancelDeletion({
          ...(await person(caller, "conversation.delete")),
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
      if (!(await store.refuse({ ...(await act(caller)), requestId }))) {
        throw NOT_FOUND();
      }
    },

    async told(
      caller: Caller,
      conversationId: string,
    ): Promise<ConversationHidingResponse> {
      const reader = await person(caller, "conversation.hide_request");
      const ref = { by: "id", id: conversationId } as const;
      const told = await store.toldOf({ ...reader, ref });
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
          deletion: told.hidden.deletion,
          in_slack: told.hidden.inSlack,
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
        ref: { by: "id", id: conversationId },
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
