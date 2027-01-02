import {
  type ConversationHidingResponse,
  type DeleteConversationRequest,
  type HiddenConversationView,
  type HideConversationRequest,
  type HidingConversationView,
  type HidingRefusalReason,
  type ListHiddenConversationsQuery,
  type ListHiddenConversationsResponse,
  type PreviewConversationHidingResponse,
  type RestoreHiddenConversationRequest,
  slackMessageUrl,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import {
  type SessionStartChannels,
  startChannelReads,
  viewerFor,
} from "../sessions/index.ts";
import type { ConversationRefusal } from "./conversation-authority.ts";
import type {
  ConversationHidingStore,
  HiddenConversationRow,
  HidingConversation,
  HidingReader,
  HidingRef,
  HidingRefused,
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
  // A talk's address names the agent first, which is not what was asked about.
  const named = /\/dm\//.test(lower)
    ? (/[?&](?:topic|session)=([^&#]*)/.exec(lower)?.[1] ?? "")
    : lower;
  const id = UUID.exec(named)?.[0];
  return id === undefined ? null : { by: "id", id };
}

function refOf(conversation: string): HidingRef {
  const ref = hidingRefOf(conversation);
  if (ref === null) throw NOT_FOUND();
  return ref;
}

const conversationView = (
  { place, ...found }: HidingConversation,
  channelName: string | null,
  agentsSeen: ReadonlySet<string>,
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
    in_slack: place.inSlack,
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
  pull_request_urls: found.pullRequests,
  routine_count: found.routines.length,
  routines: found.routines
    .filter((routine) => agentsSeen.has(routine.agentId))
    .map(({ id, agentId, name }) => ({
      id,
      agent_id: agentId,
      name,
    })) as HidingConversationView["routines"],
  unsettled_work: found.unsettled,
  threads_stay: found.threadsStay,
});

function hiddenView(
  row: HiddenConversationRow,
  conversation: HidingConversationView | null,
): HiddenConversationView {
  const { rights } = row;
  const hidden = row.state === "hidden";
  return {
    id: row.id,
    state: row.state,
    hidden_at: row.hiddenAt.toISOString(),
    hidden_by_user_id:
      row.hiddenByUserId as HiddenConversationView["hidden_by_user_id"],
    // An owner's own word, which the notices do not tell either.
    delete_reason: rights.delete === "owner_only" ? null : row.deleteReason,
    delete_by_user_id:
      row.deleteByUserId as HiddenConversationView["delete_by_user_id"],
    delete_after: row.deleteAfter?.toISOString() ?? null,
    deleted_at: row.deletedAt?.toISOString() ?? null,
    deletion_released_at: row.deletionReleasedAt?.toISOString() ?? null,
    name_id: row.nameId,
    restorable: hidden && rights.hide === null,
    deletable: hidden && rights.delete === null,
    justification_required: rights.writtenReason,
    deletion_cancellable: row.callableOff,
    returns_when_cancelled: row.returnsWhenCalledOff,
    unused: row.unused,
    conversation,
  };
}

const REFUSED: Readonly<
  Record<
    Exclude<ConversationRefusal, "not_found">,
    { reason: HidingRefusalReason; message: string }
  >
> = {
  owner_only: {
    reason: "role",
    message: "Only an owner of the workspace does this",
  },
  primary_owner_only: {
    reason: "primary_owner_only",
    message: "Only the primary owner does this",
  },
  unseen: {
    reason: "conversation_unseen",
    message: "Only a person who may see the conversation does this",
  },
  owner_in_channel: {
    reason: "owner_in_channel",
    message:
      "An owner is in the conversation's private channel; one who is deletes it",
  },
  owner_in_share: {
    reason: "owner_in_share",
    message:
      "An owner is among those the session is shared with; one who is deletes it",
  },
  channel_unknown: {
    reason: "channel_unknown",
    message:
      "Who is in the conversation's private channel could not be confirmed; invite the app to the channel again, then try again",
  },
};

/** Why the caller may not, for a conversation they may know of. */
const refusalOf = (refusal: ConversationRefusal | null) =>
  // Not found to do one thing, and there to do the other.
  refusal === null
    ? null
    : REFUSED[refusal === "not_found" ? "unseen" : refusal].reason;

/** `inHidden`: what a conversation that is hidden already answers. */
function refuse(refused: HidingRefused, inHidden = "wrong_state"): never {
  switch (refused.outcome) {
    case "refused": {
      if (refused.refusal === "not_found") throw NOT_FOUND();
      const { reason, message } = REFUSED[refused.refusal];
      throw new SessionServiceError("FORBIDDEN", message, undefined, {
        reason_code: reason,
      });
    }
    case "reason_required":
      throw new SessionServiceError(
        "FORBIDDEN",
        refused.written
          ? "The person this conversation was with has left; say why in a justification"
          : "Choose a reason for the deletion",
        undefined,
        {
          reason_code: refused.written
            ? "justification_required"
            : "reason_required",
        },
      );
    case "wrong_state":
      throw new SessionServiceError(
        "REQUEST_STALE",
        "The state of this hidden conversation does not allow this",
        undefined,
        { reason_code: inHidden, state: refused.state },
      );
  }
}

/** Hiding and deleting conversations, and bringing them back. */
export function createConversationHidingService(deps: {
  authorization: AuthorizationPolicy;
  store: ConversationHidingStore;
  /** Names a conversation's channel; absent, it has no name. */
  channels?: SessionStartChannels;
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
    return found.map(
      (one, index) =>
        one && conversationView(one, channels[index]?.name ?? null, agentsSeen),
    );
  }

  async function rowViewsOf(
    caller: Caller,
    rows: readonly HiddenConversationRow[],
  ): Promise<HiddenConversationView[]> {
    const views = await viewsOf(
      caller,
      rows.map((row) => row.conversation),
    );
    return rows.map((row, index) => hiddenView(row, views[index] ?? null));
  }

  /**
   * The signed-in person asking, once the policy lets them. Which
   * conversations are theirs to act on is the store's to judge.
   */
  async function person(
    caller: Caller,
    action: "conversation.hide" | "conversation.delete" = "conversation.hide",
    justification?: string,
  ): Promise<HidingReader> {
    const workspace = { kind: "workspace", id: caller.ownerId } as const;
    await requirePermitted(
      authorization,
      caller,
      action,
      workspace,
      justification,
    );
    const userId = caller.actor?.userId;
    if (!userId) throw NOT_FOUND();
    return {
      workspaceId: caller.ownerId,
      userId,
      ...(await viewerFor(authorization, caller)),
    };
  }

  const act = async (
    caller: Caller,
    action: "conversation.hide" | "conversation.delete",
    justification?: string,
  ) => ({
    ...(await person(caller, action, justification)),
    principal: caller,
    receiptId: newId(),
    reasonWritten: justification !== undefined,
  });

  async function get(
    caller: Caller,
    reader: HidingReader,
    hiddenId: string,
  ): Promise<HiddenConversationView> {
    const row = await store.find({ ...reader, hiddenId });
    const [view] = row ? await rowViewsOf(caller, [row]) : [];
    if (view === undefined) throw NOT_FOUND();
    return view;
  }

  return {
    async preview(
      caller: Caller,
      conversation: string,
    ): Promise<PreviewConversationHidingResponse> {
      const reader = await person(caller);
      const found = await store.preview({
        ...reader,
        ref: refOf(conversation),
      });
      if (found.outcome === "not_found") throw NOT_FOUND();
      if (found.outcome === "hidden") {
        return { state: "hidden", hidden_id: found.hiddenId };
      }
      const [conversationShown = null] = await viewsOf(caller, [
        found.conversation,
      ]);
      return {
        state: "shown",
        hide_refusal: refusalOf(found.rights.hide),
        delete_refusal: refusalOf(found.rights.delete),
        justification_required: found.rights.writtenReason,
        already_hidden: found.hiddenWithAnother,
        conversation: conversationShown,
      };
    },

    /** One there is no such conversation of answers as one they may not see. */
    async sessionsSeen(
      caller: Caller,
      conversation: string,
    ): Promise<string[]> {
      const reader = await person(caller);
      const ref = hidingRefOf(conversation);
      return ref === null ? [] : store.sessionsSeen({ ...reader, ref });
    },

    async hide(
      caller: Caller,
      { conversation, justification }: HideConversationRequest,
    ): Promise<HiddenConversationView> {
      const by = await act(caller, "conversation.hide", justification);
      const hidden = await store.hide({ ...by, ref: refOf(conversation) });
      if (hidden.outcome === "booked") {
        const row = await store.find({ ...by, hiddenId: hidden.hiddenId });
        const [view] = row ? await rowViewsOf(caller, [row]) : [];
        if (view) return view;
        // It goes with a conversation they may know nothing of.
        throw new SessionServiceError(
          "REQUEST_STALE",
          "This conversation is booked for deletion",
          undefined,
          {
            reason_code: "already_hidden",
            state: "delete_scheduled",
            delete_after: hidden.deleteAfter.toISOString(),
          },
        );
      }
      if (hidden.outcome !== "hidden") refuse(hidden, "already_hidden");
      return get(caller, by, hidden.hiddenId);
    },

    async list(
      caller: Caller,
      { cursor, limit }: ListHiddenConversationsQuery,
    ): Promise<ListHiddenConversationsResponse> {
      const reader = await person(caller);
      const page = await store.list({ ...reader, cursor, limit });
      return {
        items: await rowViewsOf(caller, page.items),
        next_cursor: page.nextCursor,
      };
    },

    get: async (
      caller: Caller,
      hiddenId: string,
    ): Promise<HiddenConversationView> =>
      get(caller, await person(caller), hiddenId),

    async restore(
      caller: Caller,
      hiddenId: string,
      { justification }: RestoreHiddenConversationRequest,
    ): Promise<void> {
      const by = await act(caller, "conversation.hide", justification);
      const change = await store.restore({ ...by, hiddenId });
      if (change.outcome !== "done") refuse(change);
    },

    /** Out of sight at once, and deleted once the days are over. */
    async delete(
      caller: Caller,
      request: DeleteConversationRequest,
    ): Promise<HiddenConversationView> {
      const written = "justification" in request;
      const by = await act(
        caller,
        "conversation.delete",
        written ? request.justification : undefined,
      );
      const booked = await store.scheduleDeletion({
        ...by,
        ref: refOf(request.conversation),
        reason: written ? null : request.reason,
      });
      if (booked.outcome !== "hidden") refuse(booked);
      return get(caller, by, booked.hiddenId);
    },

    async cancelDeletion(caller: Caller, hiddenId: string): Promise<void> {
      // Whoever's 1:1 it is calls off that of an unused session too.
      const by = await act(caller, "conversation.hide");
      const change = await store.cancelDeletion({ ...by, hiddenId });
      if (change.outcome !== "done") refuse(change);
    },

    async told(
      caller: Caller,
      conversationId: string,
    ): Promise<ConversationHidingResponse> {
      const { mayHide, mayDelete, hidden } = await store.toldOf({
        ...(await person(caller)),
        ref: { by: "id", id: conversationId },
      });
      return {
        may_hide: mayHide,
        may_delete: mayDelete,
        hidden: hidden && {
          id: hidden.id,
          hidden_at: hidden.hiddenAt.toISOString(),
          restored_by: hidden.restoredBy,
          delete_after: hidden.deleteAfter?.toISOString() ?? null,
          returns_when_cancelled: hidden.returnsWhenCalledOff,
          unused: hidden.unused,
          deletion: hidden.deletion,
          in_slack: hidden.inSlack,
        },
      };
    },
  };
}

export type ConversationHidingService = ReturnType<
  typeof createConversationHidingService
>;
