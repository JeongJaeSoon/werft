import {
  AGENT_BUDGET_ZERO_REASON,
  type AuthorizationDecision,
  type AuthorizationRequest,
  type AuthorizationSubject,
  INSTALLATION_SESSION_SCOPE_VALUES,
  type SlackChannelSharing,
  type SlackEventAgent,
  type SlackEventDropReason,
  type SlackEventKey,
  type SlackNotice,
  type SlackSurfaceAction,
  type SlackUser,
  type SlackUserKind,
  type SurfaceCeiling,
  slackNoticeFor,
  slackUserKindOf,
  TURN_AGENT_DELETED_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  WORKSPACE_STOPPED_REASON,
} from "@werft-ai/contracts";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  type Caller,
  type LinkedAccountStore,
  SessionServiceError,
  type SurfaceBindingLookup,
} from "@werft-ai/platform";

/**
 * The agent a Slack event moves, for the Slack channel to call on every event
 * it processes: read now, never cached. `agentId` is the agent the event's
 * request URL names, when it names one; an event for another agent than the
 * app's is dropped.
 */
export async function agentForSlackEvent(
  store: Pick<AgentIdentityStore, "resolveSlackEvent">,
  event: SlackEventKey & { agentId?: string },
): Promise<SlackEventAgent> {
  const resolved = await store.resolveSlackEvent({
    appId: event.appId,
    teamId: event.teamId,
  });
  if (
    resolved.status === "resolved" &&
    event.agentId !== undefined &&
    event.agentId.toLowerCase() !== resolved.agentId
  ) {
    return { status: "dropped", reason: "agent_mismatch" };
  }
  return resolved;
}

export type SlackInput = {
  /** The event's app and team, and the agent its request URL names. */
  event: SlackEventKey & { agentId?: string };
  /** Who typed, or who pressed the button — never the thread's requester. */
  user: SlackUser;
  /**
   * `user` is a Slack bot the agent may answer: judged as the agent, with
   * no linked account looked up.
   */
  bot?: boolean;
  action: SlackSurfaceAction;
  /**
   * Where it was typed or pressed. Every DM with the bot shares the
   * install's one DM binding, so a DM's own channel id is not read.
   */
  channel: { id: string; dm: boolean };
  /**
   * A new conversation is asked of the channel's binding; a follow-up or a
   * button, of its session.
   */
  resource:
    | { kind: "surface_binding"; releaseId?: string; channelChange?: true }
    | {
        kind: "session" | "session_link";
        id: string;
        /** The permission or question request a press on its card answers. */
        pendingRequestId?: string;
        /** A `session.submit` that is no message (AuthorizationResource). */
        sessionAct?: "control";
      };
  requestId: string;
  /** The web page where a person links their Slack account. */
  connectUrl: string;
  /**
   * Asks Slack whether another organization shares the channel and records
   * the answer on its binding. Called for every allowed input in a channel,
   * told before or not: a share whose channel_shared event never came is
   * found by the next input, before the session's MCP calls are judged on
   * it. A failure leaves the channel unconfirmed.
   */
  observeSharing?: (agentId: string) => Promise<SlackChannelSharing | null>;
  /**
   * Refused before the policy for this reason: the request is judged as
   * nothing, and the deny is kept and told as the policy's would be.
   */
  refuse?: "surface_mismatch";
};

const NO_CEILING: SurfaceCeiling = { actions: [], disclosure: "summary" };

export type SlackDecision =
  // Not this agent's app, or the app is gone: nothing runs and nobody is told.
  // `channel_left`: the bot is out of the channel, so nobody is told either;
  // `channel_gone`: Slack deleted it. `account_deactivated`: Slack turned the
  // account off, so nobody is there to be told.
  | {
      status: "dropped";
      reason:
        | SlackEventDropReason
        | "account_deactivated"
        | "channel_left"
        | "channel_gone";
    }
  | {
      status: "decided";
      workspaceId: string;
      agentId: string;
      decision: AuthorizationDecision;
      installationId: string;
      /** What the decision judged: what a session call goes on as. */
      subject: AuthorizationSubject;
      /** Who the input is recorded as; set only when it may proceed. */
      actorUserId: string | null;
      /** What to show the person alone, once per thread; null for none. */
      notice: SlackNotice | null;
      pending: { id: string; revision: number } | null;
    };

/** The refusal's machine-readable reason, when its details carry one. */
export function reasonCodeOf(details: unknown): string | undefined {
  const reason = (details as { reason_code?: unknown } | null)?.reason_code;
  return typeof reason === "string" ? reason : undefined;
}

/** What to say of an answer to a card its presser may not give. */
export function approvalRefusedFor(
  error: SessionServiceError,
):
  | "memberApprovalOnly"
  | "lastingChoice"
  | "codeChannelOnly"
  | "noApproveRight" {
  switch (reasonCodeOf(error.details)) {
    case "member_approval_only":
      return "memberApprovalOnly";
    case "lasting_choice":
      return "lastingChoice";
    case "code_channel_only":
      return "codeChannelOnly";
    default:
      return "noApproveRight";
  }
}

/**
 * Why a [Continue] started no turn: a later one already went on from it, or
 * what to say where Slack edited or deleted its message since, who asks may
 * only view the session, or the session page says why it cannot go on (a
 * turn's `continue_refused`); null for any other error.
 */
export function continueRefusedFor(
  error: unknown,
):
  | "superseded"
  | "continueEdited"
  | "continueDeleted"
  | "workViewOnly"
  | "continueNotNow"
  | null {
  if (!(error instanceof SessionServiceError)) return null;
  switch (error.code) {
    case "CONTROL_SUPERSEDED":
      return "superseded";
    case "SOURCE_DELETED":
      return "continueDeleted";
    case "CHECKPOINT_UNAVAILABLE":
      return "continueNotNow";
  }
  switch (reasonCodeOf(error.details)) {
    case "source_edited":
      return "continueEdited";
    case "share_view_only":
      return "workViewOnly";
    case AGENT_BUDGET_ZERO_REASON:
    case TURN_AGENT_DELETED_REASON:
    case TURN_EMERGENCY_STOPPED_REASON:
    case WORKSPACE_STOPPED_REASON:
    case "handed_work":
    case "requester_inactive":
    case "writer_unnamed":
      return "continueNotNow";
    default:
      return null;
  }
}

/**
 * The caller a decided Slack input calls the session service as: the
 * installation, recorded as the person its linked account names, under the
 * same subject the decision judged.
 */
export function slackCallerOf(
  decision: Extract<SlackDecision, { status: "decided" }>,
  requestId: string,
): Caller {
  const link = decision.subject.linked_account;
  const bot = decision.subject.surface.slack_bot_user_id;
  return {
    ownerId: decision.workspaceId,
    actor: {
      principal: { kind: "installation", id: decision.installationId },
      userId: decision.actorUserId,
      workspaceId: decision.workspaceId,
      apiKeyId: null,
      ...(link === undefined
        ? {}
        : { linkedAccount: { id: link.id, revision: link.revision } }),
      ...(link === undefined ||
      decision.subject.surface.slack_user_kind === undefined
        ? {}
        : { slackUserKind: decision.subject.surface.slack_user_kind }),
      // A bot is recorded as itself, acting as the agent that allows it.
      ...(bot === undefined
        ? {}
        : { agentId: decision.agentId, slackBotUserId: bot }),
    },
    subject: decision.subject,
    requestId,
  };
}

const KIND_REACH: Record<SlackUserKind, number> = {
  member: 0,
  guest: 1,
  external: 2,
};

/**
 * The caller of a turn several Slack posts make together, `authors` the kind
 * of each post's author as far as it was read: a guest or a person of another
 * organization among them makes the turn theirs, so their words never reach
 * the workspace's MCP servers under a member's turn. An author whose kind was
 * not read beside members only leaves the turn's kind unknown, which refuses
 * the same and tells the person it could not be confirmed.
 */
export function slackBatchCallerOf(
  caller: Caller,
  authors: readonly (SlackUserKind | undefined)[],
): Caller {
  const { actor } = caller;
  const own = actor?.slackUserKind;
  if (actor === undefined || own === undefined) return caller;
  let widest = own;
  let unread = false;
  for (const author of authors) {
    if (author === undefined) unread = true;
    else if (KIND_REACH[author] > KIND_REACH[widest]) widest = author;
  }
  // Members beside an author not read: who that is stays unknown, so the
  // turn keeps no kind and is held as unconfirmed, not told a guest asked.
  if (unread && widest === "member") {
    const { slackUserKind: _unread, ...unknown } = actor;
    return { ...caller, actor: unknown };
  }
  return widest === own
    ? caller
    : { ...caller, actor: { ...actor, slackUserKind: widest } };
}

/**
 * The whole access-control half of a Slack mention or button: the agent the app
 * belongs to, the person the Slack account links to now, then the decision and
 * the notice for a refusal. The Slack channel calls this once per input it
 * processes and for every button press, with the person who pressed it.
 */
export async function authorizeSlackInput(
  deps: {
    authorization: AuthorizationPolicy;
    agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
    links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
    bindings: Pick<
      SurfaceBindingLookup,
      "resolveSlackChannel" | "findPendingApproval" | "findLiveSlackChannel"
    >;
  },
  input: SlackInput,
): Promise<SlackDecision> {
  const agent = await agentForSlackEvent(deps.agents, input.event);
  if (agent.status === "dropped") {
    return { status: "dropped", reason: agent.reason };
  }
  // Slack still lists a deactivated account: nothing starts from what it
  // wrote or pressed, and its Werft link may not say so yet.
  if (input.user.deleted === true) {
    return { status: "dropped", reason: "account_deactivated" };
  }
  const { workspaceId, agentId } = agent;
  const stored = await deps.bindings.resolveSlackChannel(
    agent.installationId,
    input.channel.dm ? null : input.channel.id,
  );
  // A channel the bot left is not told anything: the bot is not in it, and
  // a refusal posted there would be a reply from a channel it was removed from.
  if (stored === null && !input.channel.dm) {
    const live = await deps.bindings.findLiveSlackChannel(
      agent.installationId,
      input.channel.id,
    );
    if (live?.status === "left" || live?.status === "gone") {
      return {
        status: "dropped",
        reason: live.status === "left" ? "channel_left" : "channel_gone",
      };
    }
  }
  // An unbound, switched-off or other agent's channel takes nothing. It is
  // still decided, so the refusal is recorded and the person told.
  const binding =
    stored !== null && stored.mode !== "off" && stored.agentId === agentId
      ? stored
      : null;
  const pending =
    stored === null && !input.channel.dm
      ? await deps.bindings.findPendingApproval(
          agent.installationId,
          input.channel.id,
        )
      : null;

  const linked =
    input.bot === true
      ? ({ status: "unlinked" } as const)
      : await deps.links.resolveLinkedSubject({
          provider: "slack",
          externalTenant: input.event.teamId,
          externalUserId: input.user.id,
        });
  const subject: AuthorizationSubject = {
    principal: {
      kind: "installation",
      id: agent.installationId,
      // An installation's partition is its workspace's.
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: [...INSTALLATION_SESSION_SCOPE_VALUES],
    },
    // Passed even when stale or offboarded, so the decision names why.
    ...(linked.status === "unlinked"
      ? {}
      : {
          actor_user_id: linked.userId,
          linked_account: linked.linkedAccount,
        }),
    surface: {
      kind: "slack",
      ...(binding === null
        ? {}
        : {
            binding_id: binding.id,
            ...(binding.channelKind === null
              ? {}
              : { channel_kind: binding.channelKind }),
          }),
      slack_user_kind: slackUserKindOf(input.user, input.event.teamId),
      ceiling: binding?.ceiling ?? NO_CEILING,
      agent_id: agentId,
      ...(input.channel.dm ? {} : { channel_id: input.channel.id }),
      ...(input.bot === true ? { slack_bot_user_id: input.user.id } : {}),
    },
  };
  const { resource } = input;
  const request = {
    subject,
    action: input.action,
    resource:
      resource.kind !== "surface_binding"
        ? {
            kind: resource.kind,
            id: resource.id,
            owner_scope: workspaceId,
            ...(resource.pendingRequestId === undefined
              ? {}
              : { pending_request_id: resource.pendingRequestId }),
            ...(resource.sessionAct && { session_act: resource.sessionAct }),
          }
        : {
            kind: "surface_binding",
            owner_scope: workspaceId,
            ...(binding === null
              ? { id: null, agent_id: agentId }
              : { id: binding.id }),
            ...(resource.releaseId === undefined
              ? {}
              : { release_id: resource.releaseId }),
            ...(resource.channelChange && {
              channel_change: resource.channelChange,
            }),
          },
    request_id: input.requestId,
  } satisfies AuthorizationRequest;
  const refused = (reason: "surface_mismatch" | "shared_channel_off") => {
    const { refuse } = deps.authorization;
    // A refusal that would go unkept.
    if (!refuse) throw new Error("this authorization policy keeps no refusal");
    return refuse(request, reason);
  };
  let decision =
    input.refuse === undefined
      ? await deps.authorization.authorize(request)
      : await refused(input.refuse);
  if (decision.outcome === "allow" && binding !== null && !input.channel.dm) {
    // A press asks no one: what was last heard of the channel holds.
    const sharing =
      input.observeSharing === undefined
        ? binding.externalShared === true
          ? "external"
          : "internal"
        : await input.observeSharing(agentId).catch(() => null);
    const asksWork =
      input.action === "session.submit" &&
      !("sessionAct" in resource && resource.sessionAct === "control");
    if (asksWork && sharing !== "internal" && binding.sharedCalls === false) {
      decision = await refused("shared_channel_off");
    }
  }
  return {
    status: "decided",
    workspaceId,
    agentId,
    decision,
    installationId: agent.installationId,
    subject,
    actorUserId:
      decision.outcome !== "deny" && linked.status === "linked"
        ? linked.userId
        : null,
    notice:
      pending !== null && decision.outcome === "deny"
        ? { message: "pendingApproval" }
        : slackNoticeFor(decision, input.action, {
            connectUrl: input.connectUrl,
            dm: input.channel.dm,
          }),
    pending: decision.outcome === "deny" ? pending : null,
  };
}
