import {
  type Principal as AuthenticatedPrincipal,
  type AuthorizationAction,
  type AuthorizationDecision,
  type AuthorizationReason,
  type AuthorizationRequest,
  type AuthorizationResource,
  type AuthorizationSubject,
  type AuthorizationSurface,
  accessAxisOf,
  actionAppliesTo,
  authorizationRequestSchema,
  conversationIdSchema,
  type DeciderKey,
  ownerScopeOf,
  type PrincipalRef,
  RESTRICTED_BY_ADMIN_REASON,
  type ReceiptActor,
  type SessionScope,
  type SlackUserKind,
  scopesForRole,
  type WebSessionId,
  WORKSPACE_MANAGER_ROLES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  PrivateChannelPlace,
  RequestPlace,
  SessionOrigin,
  SessionShareStore,
  SessionViewer,
} from "../sessions/ports/session-share-store.ts";
import type { ChannelMemberCheckable } from "../surface/ports/channel-member-checkable.ts";
import type { SurfaceBindingLookup } from "../surface/ports/surface-binding-store.ts";
import {
  ACTION_SCOPES,
  AGENT_ADMIN_ACTIONS,
  AGENT_INSIDE_ACTIONS,
  AGENT_READ_ACTIONS,
  CONVERSATION_ACTIONS,
  judgedAction,
  MANAGEMENT_ROLES,
  OUT_OF_SHARE_ACTIONS,
  PRIMARY_OWNER_ACTIONS,
  RECORDED_ALLOW_ACTIONS,
  scopeOf,
} from "./action-rules.ts";
import { type AgentRelation, decideReach } from "./agent-reach.ts";
import type { UsageDecision } from "./agent-usage-decision.ts";
import { approves, approvesEach } from "./approvers.ts";
import {
  channelCeilingAdmits,
  channelCeilingScopes,
} from "./channel-ceiling.ts";
import {
  ASSIGNABLE_ACTIONS,
  permissionEffect,
  permissionFor,
} from "./permission-policy.ts";
import type {
  AgentAuthority,
  AgentUsageReader,
  UsageRequester,
} from "./ports/agent-usage-store.ts";
import type {
  ConversationAccess,
  ConversationViewer,
} from "./ports/conversation-access.ts";
import type { DecisionLog } from "./ports/decision-log.ts";
import type { PermissionReader } from "./ports/permission-store.ts";
import { routineRunSeen } from "./routine-run-private-channels.ts";
import { AuthorizationUndecidedError } from "./service-errors.ts";

export type RecordedActor = {
  principal: PrincipalRef;
  userId: string | null;
  workspaceId: string | null;
  apiKeyId: string | null;
  /** The agent an agent key calls as; null for every other credential. */
  agentId?: string | null;
  /** Who issued the key in `apiKeyId`; null when its row names nobody. */
  apiKeyIssuerId?: string | null;
  apiKeyKind?: DeciderKey["kind"] | null;
  /** The Slack link a person spoke through; a write re-reads it. */
  linkedAccount?: { id: string; revision: number };
  /** Who that Slack person is to the installing workspace, as decided. */
  slackUserKind?: SlackUserKind;
  /** The console login this request came in on; a write does not re-read it. */
  webSessionId?: WebSessionId;
  /**
   * The allowed Slack bot whose mention this is, for `agentId`; no person.
   * A write re-reads the agent's allow list.
   */
  slackBotUserId?: string;
  /**
   * The routine whose run this is, for `agentId`; no person and no bot. A
   * write re-reads the routine.
   */
  routineId?: string;
};

/** The partition a store reads and writes under. */
export type Principal = {
  ownerId: string;
  actor?: RecordedActor;
  requestId?: string;
};

/**
 * A receipt names the credential, the person the policy resolved behind it,
 * and the agent whose key it is. `agent_id` says who called, not whose
 * session it acted on.
 */
export function receiptActorOf(principal: Principal): ReceiptActor | null {
  const actor = principal.actor;
  if (!actor) return null;
  return {
    principal: actor.principal,
    actor_user_id: actor.userId,
    agent_id: actor.agentId ?? null,
  };
}

/** The key behind an approval, for its receipt; null for anyone else. */
export function deciderKeyOf(principal: Principal): DeciderKey | null {
  const actor = principal.actor;
  if (!actor?.apiKeyId) return null;
  const agent = (actor.agentId ?? null) !== null;
  return {
    id: actor.apiKeyId,
    kind: actor.apiKeyKind ?? (agent ? "agent" : "personal"),
    issued_by_user_id: actor.apiKeyIssuerId ?? (agent ? null : actor.userId),
  };
}

/**
 * Who calls a service. `ownerId` is what the stores partition on; the policy
 * checks it against the subject, so a caller assembled with another owner's
 * partition is told the resource does not exist.
 */
export type Caller = Principal & {
  subject: AuthorizationSubject;
  requestId: string;
};

/** `storedKey` is set only when authentication found the key's row. */
export function callerFor(
  principal: AuthenticatedPrincipal,
  surface: AuthorizationSurface,
  requestId: string,
  storedKey?: {
    creatorId: string | null;
    agentId?: string | null;
    issuerId?: string | null;
    kind?: DeciderKey["kind"];
  },
  webSessionId?: WebSessionId,
): Caller {
  const userId =
    principal.kind === "user"
      ? principal.id
      : principal.kind === "api_key"
        ? (storedKey?.creatorId ?? null)
        : null;
  return {
    ownerId: ownerScopeOf(principal),
    actor: {
      principal: { kind: principal.kind, id: principal.id },
      userId,
      workspaceId: principal.workspace_id,
      apiKeyId: principal.kind === "api_key" && storedKey ? principal.id : null,
      agentId:
        principal.kind === "api_key" ? (storedKey?.agentId ?? null) : null,
      apiKeyIssuerId:
        principal.kind === "api_key" ? (storedKey?.issuerId ?? null) : null,
      apiKeyKind:
        principal.kind === "api_key" ? (storedKey?.kind ?? null) : null,
      ...(webSessionId === undefined ? {} : { webSessionId }),
    },
    subject: {
      principal,
      ...(userId === null ? {} : { actor_user_id: userId }),
      surface,
    },
    requestId,
  };
}

export type IdentityReading =
  | {
      status: "ok";
      principal: AuthenticatedPrincipal;
      keyCreator?: { userId: string; role: WorkspaceRole };
      /** Set for a person who is their workspace's primary owner now. */
      primaryOwner?: true;
      /**
       * Set for an agent key, for a Slack bot the agent allows and for a
       * routine's run: the one agent it reaches, with no person behind it.
       */
      keyAgentId?: string;
      /**
       * Set for a routine's run alone: the channel its routine posts in, as
       * the routine's row has it now.
       */
      routineChannelId?: string;
    }
  | {
      status: Extract<
        AuthorizationReason,
        "unlinked" | "disabled" | "stale_link"
      >;
    };

// The identity as it stands now, read for every decision and never cached
// across requests.
export interface IdentityReader {
  reread(
    subject: AuthorizationSubject & { principal: AuthenticatedPrincipal },
  ): Promise<IdentityReading>;
}

// An installation names no person until linked accounts exist, so it is
// unlinked.
export const authenticatedIdentity: IdentityReader = {
  async reread(subject) {
    return subject.principal.kind === "installation"
      ? { status: "unlinked" }
      : { status: "ok", principal: subject.principal };
  },
};

export type { AgentAuthority, AgentUsageReader, UsageRequester };

// Without a store an agent is only ever named directly, and nobody
// administers one.
export const noAgentAuthority: AgentAuthority = {
  async agentOf(_workspaceId, resource) {
    return resource.kind === "agent" ? resource.id : null;
  },
  async isAdmin() {
    return false;
  },
};

/** The workspace's Slack guest setting, read for every guest's decision. */
export interface SlackGuestSetting {
  enabled(workspaceId: string): Promise<boolean>;
}

// Without a settings store the setting is its default: off.
export const slackGuestsDisabled: SlackGuestSetting = {
  async enabled() {
    return false;
  },
};

/** Who made a session and whom it is shared with, read for every decision. */
export type SessionAccess = Pick<
  SessionShareStore,
  "visibleTo" | "originOf" | "cleanedUp"
> &
  Partial<Pick<SessionShareStore, "privateChannels" | "requestPlace">>;

// Member checks run at once per decision; more would spend the Slack
// install's rate limit on one list.
const PRIVATE_CHANNEL_CHECKS_AT_ONCE = 8;

// Without a store no session was ever re-shared, so each reads workspace;
// whose session it is cannot be read, so nobody may change that.
export const workspaceWideSessions: SessionAccess = {
  async visibleTo() {
    return true;
  },
  async originOf() {
    throw new Error("no session share store");
  },
  async cleanedUp() {
    return null;
  },
};

export const POLICY_VERSION = "m17";

const SEES_NO_CONVERSATION: ConversationViewer = {
  userId: null,
  agentIds: [],
  presentIn: [],
};

/** conversationViewerOf for a caller; a policy without it lets none be seen. */
export async function conversationViewerFor(
  authorization: Pick<AuthorizationPolicy, "conversationViewerOf">,
  caller: Pick<Caller, "subject" | "ownerId">,
  agentIds: readonly string[],
): Promise<ConversationViewer> {
  return (
    (await authorization.conversationViewerOf?.(
      caller.subject,
      caller.ownerId,
      agentIds,
    )) ?? SEES_NO_CONVERSATION
  );
}

export interface AuthorizationPolicy {
  /**
   * The agent a release belongs to and who this subject is to it, for a
   * start that must answer as a missing release when they may not start it.
   * Null when the release or the subject cannot be resolved: the caller goes
   * on as for any other release. Records nothing.
   */
  usageOfRelease?(
    subject: AuthorizationSubject,
    ownerScope: string,
    releaseId: string,
  ): Promise<{ agentId: string; relation: AgentRelation } | null>;
  /**
   * `record: false` decides without keeping the decision: for what a screen
   * offers, never for an act. `record: "deny"` keeps every outcome but an
   * allow, which it hands back unrecorded for an act whose store keeps it
   * with the change (`UnrecordedAllow`).
   */
  authorize(
    request: AuthorizationRequest,
    options?: { record?: false | "deny" },
  ): Promise<AuthorizationDecision>;
  /**
   * A deny for `reason`, decided before the policy by a caller that found
   * the request itself does not hold (a Slack press whose value is not of
   * the message pressed), kept in the log as authorize keeps its own.
   * createAuthorizationPolicy's has it; a caller that needs it says so in
   * its own type.
   */
  refuse?(
    request: AuthorizationRequest,
    reason: "surface_mismatch",
  ): Promise<AuthorizationDecision>;
  /**
   * The conversations of the private channels whose sessions this subject may
   * pass the door of now (SessionViewer.privateChannels), for a read across
   * sessions. Records nothing. Only cached member lists are read, so a channel
   * with none is left out (what is not confirmed is hidden) and `pending` says
   * one is being read; `pendingConversationIds` names which.
   */
  privateChannelsOf?(
    subject: AuthorizationSubject,
    ownerScope: string,
  ): Promise<{
    conversationIds: string[];
    pending: boolean;
    pendingConversationIds?: string[];
  }>;
  /**
   * What conversation.view decides, for a read across the conversations of
   * `agentIds`: a value the read's store narrows its query by. Records
   * nothing. Only cached member lists are read, so a private channel with none
   * is left out and a later read may give it; nothing says so, since that
   * would tell the reader there is one.
   */
  conversationViewerOf?(
    subject: AuthorizationSubject,
    ownerScope: string,
    agentIds: readonly string[],
  ): Promise<ConversationViewer>;
  /**
   * For each open request asked at `places` (in the owner's sessions the
   * cleanup did not hide), whether this subject may answer it: what
   * session.approve with its pending_request_id decides, the subject read
   * once for all of them. Records nothing. Null on Slack, whose ceilings are
   * judged a session at a time.
   */
  answerableAmong?(
    subject: AuthorizationSubject,
    ownerScope: string,
    places: readonly RequestPlace[],
  ): Promise<boolean[] | null>;
}

export {
  ACTION_SCOPES,
  AGENT_ADMIN_ACTIONS,
  AGENT_READ_ACTIONS,
  CONVERSATION_ACTIONS,
  MANAGEMENT_ROLES,
  OUT_OF_SHARE_ACTIONS,
  PRIMARY_OWNER_ACTIONS,
  RECORDED_ALLOW_ACTIONS,
  scopeOf,
};

const WORKSPACE_MANAGERS: readonly WorkspaceRole[] = WORKSPACE_MANAGER_ROLES;

function within(
  scopes: readonly SessionScope[],
  role: WorkspaceRole,
): SessionScope[] {
  const ceiling = new Set(scopesForRole(role));
  return scopes.filter((scope) => ceiling.has(scope));
}

function authorityScopes(reading: {
  principal: AuthenticatedPrincipal;
  keyCreator?: { role: WorkspaceRole };
}): SessionScope[] {
  const { principal, keyCreator } = reading;
  if (principal.kind === "user")
    return within(principal.scopes, principal.role);
  if (keyCreator) return within(principal.scopes, keyCreator.role);
  return [...principal.scopes];
}

// A personal key looks as its creator; an agent key, or a key from before
// workspaces, is no member and looks as itself.
function viewerOf(reading: {
  principal: AuthenticatedPrincipal;
  keyCreator?: { userId: string };
  keyAgentId?: string;
}): SessionViewer {
  const { principal } = reading;
  if (principal.kind === "user")
    return { userId: principal.id, apiKeyId: null, keyAgentId: null };
  if (principal.kind === "api_key") {
    return {
      userId: reading.keyCreator?.userId ?? null,
      apiKeyId: principal.id,
      keyAgentId: reading.keyAgentId ?? null,
    };
  }
  // An allowed bot looks as its agent, as that agent's key does.
  return {
    userId: null,
    apiKeyId: null,
    keyAgentId: reading.keyAgentId ?? null,
  };
}

function claimedActorMatches(
  subject: AuthorizationSubject,
  reading: Extract<IdentityReading, { status: "ok" }>,
): boolean {
  const expected =
    reading.principal.kind === "user"
      ? reading.principal.id
      : reading.keyCreator?.userId;
  return subject.actor_user_id === expected;
}

// False for an ordinary allow, kept all the same and marked as one. A reason
// is given to be kept: every decision that carries one is no ordinary allow.
export function mustRecord(
  request: AuthorizationRequest,
  decision: AuthorizationDecision,
): boolean {
  return (
    decision.outcome !== "allow" ||
    RECORDED_ALLOW_ACTIONS.has(request.action) ||
    accessAxisOf(request.action) !== null ||
    request.subject.justification !== undefined ||
    (request.subject.surface.kind === "slack" &&
      request.action === "session.submit")
  );
}

type Judgement = [
  AuthorizationReason,
  SessionScope[],
  redact?: true | undefined,
  // With cleaned_up, for one who could have seen the session.
  cleanedUpAt?: Date,
];

export function createAuthorizationPolicy(
  deps: {
    identity?: IdentityReader;
    permissions?: PermissionReader;
    agents?: AgentAuthority;
    slackGuests?: SlackGuestSetting;
    sessions?: SessionAccess;
    /** Without it no one passes a private channel's door. */
    channelMembers?: ChannelMemberCheckable;
    /** Without it every conversation decision is refused. */
    conversations?: ConversationAccess;
    /** Without it no one turns a channel on as its member. */
    bindings?: Pick<SurfaceBindingLookup, "findBinding">;
    newDecisionId?: () => string;
    decisions?: DecisionLog;
    /**
     * Which failures mean the store could not be read. authorize() throws
     * AuthorizationUndecidedError for those instead of refusing; without
     * it every failure is a refusal.
     */
    storageUnavailable?: (error: unknown) => boolean;
    /** Hears the failures that end in a refusal instead of an error. */
    logger?: {
      warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
    };
  } = {},
): AuthorizationPolicy &
  Required<Pick<AuthorizationPolicy, "refuse" | "conversationViewerOf">> {
  const identity = deps.identity ?? authenticatedIdentity;
  const errorName = (error: unknown) =>
    error instanceof Error ? error.name : typeof error;
  const agents = deps.agents ?? noAgentAuthority;
  const slackGuests = deps.slackGuests ?? slackGuestsDisabled;
  const sessions = deps.sessions ?? workspaceWideSessions;

  async function agentOfResource(
    resource: AuthorizationResource,
  ): Promise<string | null> {
    if (resource.id === null) return resource.agent_id?.toLowerCase() ?? null;
    const agentId = await agents.agentOf(resource.owner_scope, {
      kind: resource.kind,
      id: resource.id,
    });
    return agentId?.toLowerCase() ?? null;
  }
  // A person's session is theirs alone to share; a key's session is the
  // workspace's managers' and its agent's admins'.
  async function mayShare(
    principal: AuthenticatedPrincipal,
    workspaceId: string,
    sessionId: string,
  ): Promise<boolean> {
    if (principal.kind !== "user") return false;
    const origin = await sessions.originOf(workspaceId, sessionId);
    if (origin === null) return false;
    if (origin.creatorUserId !== null) {
      return origin.creatorUserId.toLowerCase() === principal.id.toLowerCase();
    }
    if (WORKSPACE_MANAGERS.includes(principal.role)) return true;
    const agentId = await agents.agentOf(workspaceId, {
      kind: "session",
      id: sessionId,
    });
    return (
      agentId !== null &&
      (await agents.isAdmin(workspaceId, agentId.toLowerCase(), principal.id))
    );
  }
  // Seeing a session through its share is not answering for it,
  // nor renaming it. Its creator answers, as do its agent's admins, the
  // workspace's managers and its agent's keys, which the agent ceiling holds
  // to that agent.
  async function mayAnswer(
    reading: Extract<IdentityReading, { status: "ok" }>,
    workspaceId: string,
    sessionId: string,
  ): Promise<"ok" | "role" | "self_approval"> {
    // A caller from before workspaces (a legacy key) has no members beside it
    // to answer for, nor another key to approve instead.
    if (reading.principal.workspace_id === null) return "ok";
    const viewer = viewerOf(reading);
    const same = (a: string | null, b: string | null) =>
      a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
    let origin: SessionOrigin | null | undefined;
    if (viewer.apiKeyId !== null) {
      origin = await sessions.originOf(workspaceId, sessionId);
      if (same(origin?.creatorApiKeyId ?? null, viewer.apiKeyId)) {
        return "self_approval";
      }
    }
    if (reading.keyAgentId !== undefined) return "ok";
    const role =
      reading.principal.kind === "user"
        ? reading.principal.role
        : reading.keyCreator?.role;
    if (role !== undefined && WORKSPACE_MANAGERS.includes(role)) return "ok";
    if (origin === undefined) {
      origin = await sessions.originOf(workspaceId, sessionId);
    }
    if (origin === null) return "role";
    if (same(origin.creatorUserId, viewer.userId)) return "ok";
    if (viewer.userId === null) return "role";
    const agentId = await agents.agentOf(workspaceId, {
      kind: "session",
      id: sessionId,
    });
    return agentId !== null &&
      (await agents.isAdmin(workspaceId, agentId.toLowerCase(), viewer.userId))
      ? "ok"
      : "role";
  }
  // A tool permission or question card, by the approver table. Only a
  // signed-in person answers one: a key, personal or an agent's, never does,
  // and the key that made the session is told so with its own reason. A
  // caller with no workspace is no person of one, so this table does not
  // judge it.
  async function mayApprove(
    reading: Extract<IdentityReading, { status: "ok" }>,
    workspaceId: string,
    sessionId: string,
    requestId: string,
  ): Promise<"ok" | "role" | "self_approval" | "not_found"> {
    const { principal } = reading;
    if (principal.workspace_id === null) return "ok";
    if (principal.kind !== "user") {
      if (principal.kind === "api_key") {
        const origin = await sessions.originOf(workspaceId, sessionId);
        if (
          origin?.creatorApiKeyId != null &&
          origin.creatorApiKeyId.toLowerCase() === principal.id.toLowerCase()
        ) {
          return "self_approval";
        }
      }
      return "role";
    }
    const at = await sessions.requestPlace?.(workspaceId, sessionId, requestId);
    // No such request here, so nobody is its approver: a request registered
    // after this read is never let through on the session's terms.
    if (at == null) return "not_found";
    const allowed = await approves(
      at,
      {
        userId: principal.id,
        role: principal.role,
        isAgentAdmin: () =>
          at.agentId === null
            ? Promise.resolve(false)
            : agents.isAdmin(workspaceId, at.agentId, principal.id),
      },
      deps.channelMembers,
    );
    return allowed ? "ok" : "role";
  }
  // A person starts as themselves, a personal key as its creator; an agent
  // key is inside its own agent, the only one its ceiling lets it reach.
  async function readInside(
    reading: Extract<IdentityReading, { status: "ok" }>,
    workspaceId: string,
    agentId: string,
  ): Promise<boolean> {
    if (reading.keyAgentId !== undefined) return true;
    const { principal } = reading;
    const starter =
      principal.kind === "user"
        ? { userId: principal.id, role: principal.role }
        : reading.keyCreator;
    if (starter === undefined) return false;
    if (WORKSPACE_MANAGERS.includes(starter.role)) return true;
    return personInside(workspaceId, agentId, starter.userId);
  }
  const personInside: AgentAuthority["isAdmin"] = (...who) =>
    agents.isInside ? agents.isInside(...who) : agents.isAdmin(...who);

  // For a reach question where use of the agent is already judged, or is not
  // judged at all: whoever is not inside it asks as one of its users.
  const userRelation = (inside: boolean): AgentRelation =>
    inside ? "inside" : "usage";

  // A personal key uses an agent as its creator; an agent's key as that
  // agent; any other key has no person.
  async function usageFor(
    reading: Extract<IdentityReading, { status: "ok" }>,
    workspaceId: string,
    agentId: string,
  ): Promise<UsageDecision> {
    if (!agents.usageOf)
      return { allowed: true, basis: "public", teamId: null };
    const { principal } = reading;
    const person =
      principal.kind === "user"
        ? { userId: principal.id, role: principal.role }
        : {
            userId: reading.keyCreator?.userId ?? null,
            role: reading.keyCreator?.role ?? null,
          };
    return agents.usageOf(workspaceId, agentId, {
      ...person,
      keyAgentId: reading.keyAgentId ?? null,
    });
  }
  // View: a DM is its person's; a public channel is whoever may use the agent;
  // a private channel adds a live Slack link and current membership, and hides
  // whatever cannot be confirmed. Post: view, and on a channel a live link (the
  // post goes out under the person), not archived, listening not off; a web DM
  // needs none of those. Spawn: post, and the start a session on that agent
  // would need. On Slack a spawn is the linked person's, from the very place
  // the event came from.
  async function conversationReason(
    action: AuthorizationAction,
    reading: Extract<IdentityReading, { status: "ok" }>,
    workspaceId: string,
    resourceId: string | null,
    justified: boolean,
    surface: AuthorizationSurface,
  ): Promise<AuthorizationReason> {
    const { principal } = reading;
    // No key reaches a conversation, audit reads included.
    if (principal.kind !== "user") return "role";
    const id = conversationIdSchema.safeParse(resourceId);
    if (!id.success || deps.conversations === undefined) return "error";
    const conversations = deps.conversations;
    if (action === "session.audit_read") {
      if (!WORKSPACE_MANAGERS.includes(principal.role)) return "role";
      if (!justified) return "justification_required";
      return (await conversations.placeOf(workspaceId, id.data)) === null
        ? "not_found"
        : "ok";
    }
    const place = await conversations.placeOf(workspaceId, id.data);
    if (place === null) return "not_found";
    const agentId = place.agentId.toLowerCase();
    if (surface.kind === "slack") {
      // One agent's app never reaches another agent's conversations.
      if (agentId !== surface.agent_id?.toLowerCase()) return "agent_ceiling";
      // An installation speaks for the channel its event came from alone.
      const channelId = place.kind === "channel" ? place.channelId : undefined;
      if (surface.channel_id !== channelId) return "error";
    }
    const self = (userId: string) =>
      userId.toLowerCase() === principal.id.toLowerCase();
    if (place.kind === "dm") {
      if (!self(place.personUserId)) return "not_found";
      if (action === "conversation.view") return "ok";
    }
    const usable = (await usageFor(reading, workspaceId, agentId)).allowed;
    const linked = () =>
      conversations.slackLinked(workspaceId, agentId, principal.id);
    if (place.kind === "channel" && place.private) {
      // Every refusal reads the same, so a non-member learns nothing of it.
      if (
        !usable ||
        !(await linked()) ||
        !(await conversations.isMember({
          workspaceId,
          agentId,
          channelId: place.channelId,
          userId: principal.id,
        }))
      ) {
        return "not_found";
      }
    } else if (!usable) {
      return "agent_private";
    }
    if (place.kind === "channel") {
      if (action === "conversation.view") return "ok";
      if (!place.private && !(await linked())) return "unlinked";
      if (await conversations.archived(workspaceId, id.data)) {
        return "conversation_archived";
      }
      if ((await conversations.listening(workspaceId, id.data)) === "off") {
        return "listening_off";
      }
    }
    if (action === "conversation.post") return "ok";
    const reach = decideReach({
      relation: userRelation(await readInside(reading, workspaceId, agentId)),
      place:
        place.kind === "dm"
          ? "dm"
          : place.private
            ? "private_channel"
            : "public_channel",
      // A private channel's non-member was refused above.
      channelMember: true,
      act: "start",
    });
    return reach.allowed ? "ok" : reach.reason;
  }

  // For a private channel's sessions: a person who may use the agent and is a
  // member of the channel now; never a key. An event or a click from that very
  // channel (its channel read from the signed Slack payload) is a member's, so
  // Slack is not asked. Whatever cannot be confirmed hides the channel.
  // `cached` (a read across sessions) asks the cached member lists alone and
  // says which it is still `pending` on; `inline` (a decision on one session)
  // asks Slack when no list is cached.
  async function privateChannelsFor(
    reading: Extract<IdentityReading, { status: "ok" }>,
    surface: AuthorizationSurface,
    workspaceId: string,
    places: readonly PrivateChannelPlace[],
    mode: "inline" | "cached",
  ): Promise<{ seen: string[]; pending: boolean; waiting: string[] }> {
    const none = { seen: [], pending: false, waiting: [] };
    const { principal } = reading;
    const unknown = places.filter((place) => place.kindUnknown === true);
    if (unknown.length > 0) {
      deps.logger?.warn("Channel kind unknown; held private", {
        event: "session.private_channel.kind_unknown",
        conversation_count: unknown.length,
      });
    }
    if (places.length === 0 || principal.kind === "api_key") return none;
    const same = (a: string | undefined, b: string) =>
      a !== undefined && a.toLowerCase() === b.toLowerCase();
    if (principal.kind !== "user") {
      const { routineChannelId, keyAgentId } = reading;
      return {
        ...none,
        seen: routineRunSeen(routineChannelId, keyAgentId, places, mode),
      };
    }
    const members = deps.channelMembers;
    // The signed payload stands in for the member check only; the agent
    // access is checked all the same.
    const fromChannel = (place: PrivateChannelPlace) =>
      surface.kind === "slack" &&
      surface.channel_id === place.channelId &&
      same(surface.agent_id, place.agentId);
    const ask = places.filter(
      (place) => fromChannel(place) || members !== undefined,
    );
    const seen: string[] = [];
    const waiting: string[] = [];
    let pending = false;
    const sees = async (place: PrivateChannelPlace) => {
      try {
        const agentId = place.agentId.toLowerCase();
        if (!(await usageFor(reading, workspaceId, agentId)).allowed) {
          deps.logger?.warn("Private channel hidden; agent usage denied", {
            event: "session.private_channel.usage_denied",
            reason: "usage_denied",
            workspace_id: workspaceId,
            agent_id: agentId,
            channel_id: place.channelId,
          });
          return false;
        }
        if (fromChannel(place)) return true;
        if (members === undefined) return false;
        const question = {
          workspaceId,
          agentId,
          channelId: place.channelId,
          userId: principal.id,
        };
        if (mode === "inline") return await members.isMember(question);
        const answer = await members.cachedMembership(question);
        if (answer === "pending") {
          pending = true;
          waiting.push(place.conversationId);
        }
        return answer === "member";
      } catch (error) {
        if (deps.storageUnavailable?.(error)) throw error;
        deps.logger?.warn("Private channel access unconfirmed; hidden", {
          error_name: errorName(error),
        });
        return false;
      }
    };
    for (let at = 0; at < ask.length; at += PRIVATE_CHANNEL_CHECKS_AT_ONCE) {
      const batch = ask.slice(at, at + PRIVATE_CHANNEL_CHECKS_AT_ONCE);
      const answers = await Promise.all(batch.map(sees));
      batch.forEach((place, i) => {
        if (answers[i]) seen.push(place.conversationId);
      });
    }
    return { seen, pending, waiting };
  }

  // A member of the stopped private channel now turns it on, by the member
  // list Slack gave (read again on a member event, and at most its TTL old;
  // none kept is read while the caller waits), and what it cannot confirm
  // refuses. No role or
  // use of the agent is asked: being in the channel is what counts, as a stop
  // of it asks no more than its manager's right.
  async function reenableReason(
    reading: Extract<IdentityReading, { status: "ok" }>,
    resource: AuthorizationResource,
  ): Promise<AuthorizationReason> {
    const { principal } = reading;
    if (principal.kind !== "user") return "role";
    const binding =
      resource.id === null
        ? null
        : await deps.bindings?.findBinding(resource.owner_scope, resource.id);
    if (!binding) return "not_found";
    if (binding.channelKind !== "private_channel" || binding.channelId === null)
      return "not_private_channel";
    const membership = await deps.channelMembers?.membership({
      workspaceId: resource.owner_scope,
      agentId: binding.agentId,
      channelId: binding.channelId,
      userId: principal.id,
    });
    if (membership === "member") return "ok";
    return membership === "not_member"
      ? "not_channel_member"
      : "channel_member_unconfirmed";
  }

  const decisions = deps.decisions;
  const newDecisionId = deps.newDecisionId ?? (() => crypto.randomUUID());

  async function decide(request: AuthorizationRequest): Promise<Judgement> {
    const parsed = authorizationRequestSchema.safeParse(request);
    if (!parsed.success) return ["error", []];
    const { subject, action, resource } = parsed.data;
    const scope = scopeOf(action);
    const roles = MANAGEMENT_ROLES[action];
    if (!judgedAction(action) || !actionAppliesTo(action, resource.kind)) {
      return ["error", []];
    }
    if (subject.principal === null) return ["no_requester", []];
    const { surface } = subject;
    if (surface.kind === "slack") {
      // Only an installation speaks for Slack, and it always says who the
      // person is to Slack, save for a routine's run, which has no person to
      // name. Strangers go first: they are no one to link, and the guest
      // setting is not theirs to pass.
      const routine = surface.routine_id !== undefined;
      if (
        subject.principal.kind !== "installation" ||
        (surface.slack_user_kind === undefined) !== routine ||
        surface.agent_id === undefined
      ) {
        return ["error", []];
      }
      // A routine's run names no one: no person, no linked account, no bot.
      if (
        routine &&
        (subject.linked_account !== undefined ||
          subject.actor_user_id !== undefined ||
          surface.slack_bot_user_id !== undefined)
      ) {
        return ["error", []];
      }
      if (surface.slack_user_kind === "external") {
        return ["external_user", []];
      }
      if (
        surface.slack_user_kind === "guest" &&
        !(await slackGuests.enabled(subject.principal.workspace_id))
      ) {
        return ["guest_disabled", []];
      }
      // A bot names no person: it is either the bot or a linked account.
      if (
        surface.slack_bot_user_id !== undefined &&
        (subject.linked_account !== undefined ||
          subject.actor_user_id !== undefined)
      ) {
        return ["error", []];
      }
    }

    const reading = await identity.reread({
      ...subject,
      principal: subject.principal,
    });
    if (reading.status !== "ok") return [reading.status, []];
    // An allowed bot, and a routine's run, is let in as its agent and nothing
    // else.
    if (
      (surface.slack_bot_user_id !== undefined ||
        surface.routine_id !== undefined) &&
      reading.keyAgentId?.toLowerCase() !== surface.agent_id?.toLowerCase()
    ) {
      return ["unlinked", []];
    }
    if (!claimedActorMatches(subject, reading)) return ["error", []];
    if (resource.owner_scope !== ownerScopeOf(reading.principal)) {
      return ["not_found", []];
    }

    const { principal } = reading;
    const manager =
      principal.kind === "user" && WORKSPACE_MANAGERS.includes(principal.role);
    // An audit read also names the kind of reason and the record behind it.
    const justified =
      (subject.justification?.trim() ?? "") !== "" &&
      (action !== "session.audit_read" ||
        (subject.justification_category !== undefined &&
          (subject.justification_reference?.trim() ?? "") !== ""));
    if (action === "binding.reenable") {
      return [await reenableReason(reading, resource), []];
    }
    // A manager who is not the primary owner is refused before the share is
    // read; a member and a key meet the role table further down as before.
    if (
      PRIMARY_OWNER_ACTIONS.has(action) &&
      manager &&
      reading.primaryOwner !== true
    ) {
      return ["role", authorityScopes(reading)];
    }
    const { userId } = viewerOf(reading);
    const sources =
      userId &&
      deps.permissions &&
      ASSIGNABLE_ACTIONS.has(permissionFor(action))
        ? await deps.permissions.sources(resource.owner_scope, userId)
        : [];
    const effect = permissionEffect(action, sources);
    if (resource.kind === "conversation") {
      let scopes = authorityScopes(reading);
      if (surface.kind === "slack") {
        // Slack opens a start alone: seeing and posting stay the web's and
        // the API's. A start passes the ceiling a session start does.
        const start = scopeOf("session.submit");
        scopes = channelCeilingScopes(subject, surface, scopes);
        if (
          action !== "task.spawn" ||
          start === undefined ||
          !scopes.includes(start) ||
          !surface.ceiling?.actions.includes("session.submit")
        ) {
          return ["surface_ceiling", scopes];
        }
      }
      if (subject.agent !== undefined) return ["agent_ceiling", []];
      const reason = await conversationReason(
        action,
        reading,
        resource.owner_scope,
        resource.id,
        justified,
        surface,
      );
      if (reason === "ok" && effect === "deny")
        return [RESTRICTED_BY_ADMIN_REASON, scopes];
      return [reason, reason === "error" ? [] : scopes];
    }
    // The share comes next: a session outside it does not exist for this
    // subject, save for what a manager does with a reason. A tool permission
    // or question card is the approver table's instead: an agent's admin
    // answers it without the session being shared with them.
    const approvalCard =
      action === "session.approve" && resource.pending_request_id !== undefined;
    let unseen: AuthorizationReason | null = null;
    let places: PrivateChannelPlace[] = [];
    if (resource.kind === "session" && resource.id !== null) {
      places =
        (await sessions.privateChannels?.(resource.owner_scope, resource.id)) ??
        [];
      const visible = await sessions.visibleTo(
        resource.owner_scope,
        resource.id,
        {
          ...viewerOf(reading),
          privateChannels: (
            await privateChannelsFor(
              reading,
              surface,
              resource.owner_scope,
              places,
              "inline",
            )
          ).seen,
        },
      );
      // The reason a key is refused is kept apart from not_found, though
      // it answers the same.
      const hidden: AuthorizationReason =
        principal.kind === "api_key" && places.length > 0
          ? "private_channel_key"
          : "not_found";
      // The cleanup of unused sessions hides one from every action, a
      // manager's outside its share too: an admin brings it back from the
      // cleanup's own list. Only one who could have seen it hears when.
      const cleanedUpAt = await sessions.cleanedUp(
        resource.owner_scope,
        resource.id,
      );
      if (cleanedUpAt !== null) {
        return visible
          ? ["cleaned_up", [], undefined, cleanedUpAt]
          : [hidden, []];
      }
      if (action === "session.share") {
        // Behind a private channel's door its share is changed only by
        // someone who passes it: its creator gone from the channel is not.
        if (places.length > 0 && !visible) return [hidden, []];
        if (!(await mayShare(principal, resource.owner_scope, resource.id))) {
          return [visible ? "role" : hidden, []];
        }
      } else if (
        manager &&
        OUT_OF_SHARE_ACTIONS.has(action) &&
        // A private channel's policy leaves a manager its audit read alone.
        (places.length === 0 || action === "session.audit_read")
      ) {
        // Audit reads and takeovers are management screens only, so asking
        // for the reason there reveals nothing; a control without one is as
        // blind as anyone's (an admin sees not_found on the ordinary screens
        // too).
        if (!justified && (action === "session.audit_read" || !visible)) {
          if (action === "session.audit_read" || action === "member.manage") {
            return ["justification_required", []];
          }
          return [hidden, []];
        }
      } else if (!visible) {
        if (!approvalCard) return [hidden, []];
        unseen = hidden;
      }
    }

    let scopes = authorityScopes(reading);
    if (effect === "deny") return [RESTRICTED_BY_ADMIN_REASON, scopes];
    if (action === "session.share") {
      // Judged above; a key never changes a share.
    } else if (action === "workspace.read") {
      // Every member; no key and no installation reads anything here.
      if (principal.kind !== "user") return ["role", scopes];
    } else if (AGENT_READ_ACTIONS.has(action)) {
      // A person alone; no key and no installation reads an agent or its
      // settings.
      if (principal.kind !== "user") return ["role", scopes];
      if (resource.kind === "agent") {
        const agentId = await agentOfResource(resource);
        if (agentId === null) return ["not_found", scopes];
        const inside =
          WORKSPACE_MANAGERS.includes(principal.role) ||
          (await personInside(resource.owner_scope, agentId, principal.id));
        const reach = decideReach({
          relation: userRelation(inside),
          place: "web",
          act: "list_manage",
        });
        // An agent is its managing team's: outside it, it does not exist.
        if (!reach.allowed) return [reach.reason, scopes];
      }
    } else if (roles !== undefined) {
      if (principal.kind !== "user") return ["role", scopes];
      if (effect !== "allow" && !roles.includes(principal.role)) {
        const holds = AGENT_ADMIN_ACTIONS.has(action)
          ? agents.isAdmin
          : AGENT_INSIDE_ACTIONS.has(action)
            ? personInside
            : null;
        const agentId = holds && (await agentOfResource(resource));
        if (
          !holds ||
          agentId === null ||
          !(await holds(principal.workspace_id, agentId, principal.id))
        ) {
          return ["role", scopes];
        }
      }
    } else if (scope === undefined || !scopes.includes(scope)) {
      return ["role", scopes];
    } else if (
      reading.keyAgentId !== undefined &&
      (await agentOfResource(resource)) !== reading.keyAgentId.toLowerCase()
    ) {
      // A key bound to an agent reaches that agent's sessions and nothing
      // else, a list across agents included.
      return ["agent_ceiling", scopes];
    }
    let redact = false;
    if (surface.kind === "slack") {
      scopes = channelCeilingScopes(subject, surface, scopes);
      if (!channelCeilingAdmits(action, scope, scopes)) {
        return ["surface_ceiling", scopes];
      }
      // One agent's app never reaches another agent's sessions, even in the
      // same workspace.
      if (
        (await agentOfResource(resource)) !== surface.agent_id?.toLowerCase()
      ) {
        return ["agent_ceiling", scopes];
      }
      redact =
        action === "session.read" && surface.ceiling?.disclosure === "summary";
    }
    if (approvalCard && resource.id !== null) {
      const answer = await mayApprove(
        reading,
        resource.owner_scope,
        resource.id,
        resource.pending_request_id as string,
      );
      // Someone the table does not name learns nothing of a session they
      // cannot see.
      if (answer !== "ok") {
        return [answer === "role" && unseen !== null ? unseen : answer, scopes];
      }
    } else if (action === "session.approve" || action === "session.rename") {
      // Renaming is a person's act: the route takes a cookie session only.
      const answer =
        resource.id === null ||
        (action === "session.rename" && principal.kind !== "user")
          ? "role"
          : await mayAnswer(reading, resource.owner_scope, resource.id);
      if (answer !== "ok") return [answer, scopes];
    }
    // No agent identity has a ceiling to multiply by yet.
    if (subject.agent !== undefined) return ["agent_ceiling", scopes];
    if (resource.release_id !== undefined && action !== "session.submit") {
      return ["error", []];
    }
    // Who may use a private agent and who may start one, after every refusal
    // that is the same for a public one. A workspace's session that is
    // visible to the requester is judged for use too: the share does not make
    // the agent theirs.
    const judgesUse =
      action === "session.submit" &&
      principal.workspace_id !== null &&
      (resource.release_id !== undefined || resource.id !== null);
    // A start on web, api and Slack alike. An agent key is inside its own
    // agent, the only one the ceiling above lets it reach. A Slack start on an
    // agent with no release is judged too, so only those who may start it
    // learn it has none.
    const starts =
      (resource.release_id !== undefined ||
        (action === "session.submit" && resource.kind === "surface_binding")) &&
      reading.keyAgentId === undefined;
    if (judgesUse || starts) {
      const agentId = await agentOfResource(resource);
      if (agentId === null) {
        if (starts) return ["error", []];
      } else {
        const usable =
          !judgesUse ||
          (await usageFor(reading, resource.owner_scope, agentId)).allowed;
        const reach = decideReach({
          relation: !usable
            ? "outside"
            : userRelation(
                starts &&
                  (await readInside(reading, resource.owner_scope, agentId)),
              ),
          place: surface.channel_kind ?? "web",
          // A Slack event comes from inside its channel.
          channelMember: true,
          act: starts ? "start" : "continue",
        });
        if (!reach.allowed) return [reach.reason, scopes];
      }
    }
    // A start names a release of the agent it starts.
    if (resource.release_id !== undefined && resource.kind !== "session") {
      if (agents.agentOfRelease === undefined) return ["error", []];
      const releaseAgent = await agents.agentOfRelease(
        resource.owner_scope,
        resource.release_id,
      );
      if (
        releaseAgent === null ||
        releaseAgent.toLowerCase() !== (await agentOfResource(resource))
      ) {
        return ["agent_ceiling", scopes];
      }
    }
    // A summary is still a ceiling: the reason names it.
    return redact ? ["surface_ceiling", scopes, true] : ["ok", scopes];
  }

  return {
    async privateChannelsOf(subject, ownerScope) {
      const none = {
        conversationIds: [],
        pending: false,
        pendingConversationIds: [],
      };
      if (subject.principal === null || !sessions.privateChannels) return none;
      try {
        const reading = await identity.reread({
          ...subject,
          principal: subject.principal,
        });
        if (
          reading.status !== "ok" ||
          ownerScope !== ownerScopeOf(reading.principal)
        ) {
          return none;
        }
        const { seen, pending, waiting } = await privateChannelsFor(
          reading,
          subject.surface,
          ownerScope,
          await sessions.privateChannels(ownerScope, null),
          "cached",
        );
        return {
          conversationIds: seen,
          pending,
          pendingConversationIds: waiting,
        };
      } catch (error) {
        if (deps.storageUnavailable?.(error)) {
          throw new AuthorizationUndecidedError(error);
        }
        throw error;
      }
    },

    async conversationViewerOf(subject, ownerScope, agentIds) {
      const { conversations } = deps;
      // As decide refuses conversation.view before it reaches a conversation.
      if (
        subject.principal?.kind !== "user" ||
        subject.surface.kind === "slack" ||
        subject.agent !== undefined ||
        conversations === undefined
      ) {
        return SEES_NO_CONVERSATION;
      }
      try {
        const reading = await identity.reread({
          ...subject,
          principal: subject.principal,
        });
        if (
          reading.status !== "ok" ||
          !claimedActorMatches(subject, reading) ||
          ownerScope !== ownerScopeOf(reading.principal)
        ) {
          return SEES_NO_CONVERSATION;
        }
        const usable: string[] = [];
        for (const agentId of new Set(agentIds.map((a) => a.toLowerCase()))) {
          if ((await usageFor(reading, ownerScope, agentId)).allowed) {
            usable.push(agentId);
          }
        }
        const { seen } = await privateChannelsFor(
          reading,
          subject.surface,
          ownerScope,
          await conversations.privatePlaces(ownerScope, usable),
          "cached",
        );
        return {
          userId: reading.principal.id,
          agentIds: usable,
          presentIn: seen,
        };
      } catch (error) {
        if (deps.storageUnavailable?.(error)) {
          throw new AuthorizationUndecidedError(error);
        }
        deps.logger?.warn("Authorization could not decide; refusing", {
          action: "conversation.view",
          error_name: errorName(error),
        });
        return SEES_NO_CONVERSATION;
      }
    },

    async answerableAmong(subject, ownerScope, places) {
      if (subject.surface.kind === "slack") return null;
      const none = places.map(() => false);
      // What decide refuses before it reaches the session, alike for each.
      if (subject.principal === null || subject.agent !== undefined) {
        return none;
      }
      try {
        const reading = await identity.reread({
          ...subject,
          principal: subject.principal,
        });
        const scope = scopeOf("session.approve");
        if (
          reading.status !== "ok" ||
          !claimedActorMatches(subject, reading) ||
          ownerScope !== ownerScopeOf(reading.principal) ||
          scope === undefined ||
          !authorityScopes(reading).includes(scope)
        ) {
          return none;
        }
        const { principal } = reading;
        // As mayApprove: an operator from before workspaces answers, within
        // its key's agent if it has one; no other key ever does.
        if (principal.workspace_id === null) {
          const keyAgent = reading.keyAgentId?.toLowerCase();
          return places.map(
            (at) =>
              keyAgent === undefined || at.agentId?.toLowerCase() === keyAgent,
          );
        }
        if (principal.kind !== "user") return none;
        return await approvesEach(
          places,
          {
            userId: principal.id,
            role: principal.role,
            isAgentAdmin: (agentId) =>
              agents.isAdmin(ownerScope, agentId, principal.id),
          },
          deps.channelMembers,
          (error) => {
            // One request's failure refuses that one, as its own decision
            // would.
            if (deps.storageUnavailable?.(error)) throw error;
            deps.logger?.warn("Authorization could not decide; refusing", {
              action: "session.approve",
              error_name: errorName(error),
            });
            return false;
          },
        );
      } catch (error) {
        if (deps.storageUnavailable?.(error)) {
          throw new AuthorizationUndecidedError(error);
        }
        deps.logger?.warn("Authorization could not decide; refusing", {
          action: "session.approve",
          error_name: errorName(error),
        });
        return none;
      }
    },

    async usageOfRelease(subject, ownerScope, releaseId) {
      if (
        subject.principal === null ||
        agents.agentOfRelease === undefined ||
        !agents.usageOf
      ) {
        return null;
      }
      const reading = await identity.reread({
        ...subject,
        principal: subject.principal,
      });
      if (
        reading.status !== "ok" ||
        reading.principal.workspace_id === null ||
        ownerScope !== ownerScopeOf(reading.principal)
      ) {
        return null;
      }
      const agentId = await agents.agentOfRelease(ownerScope, releaseId);
      if (agentId === null) return null;
      const usage = await usageFor(reading, ownerScope, agentId.toLowerCase());
      const inside = await readInside(
        reading,
        ownerScope,
        agentId.toLowerCase(),
      );
      return {
        agentId,
        relation: usage.allowed ? userRelation(inside) : "outside",
      };
    },
    async authorize(request, options) {
      const decision_id = newDecisionId();
      let reason: AuthorizationReason;
      let effective_scopes: SessionScope[];
      let redact: true | undefined;
      let cleanedUpAt: Date | undefined;
      try {
        [reason, effective_scopes, redact, cleanedUpAt] = await decide(request);
      } catch (error) {
        if (deps.storageUnavailable?.(error)) {
          deps.logger?.warn("Authorization undecided: storage unavailable", {
            action: request.action,
            error_name: errorName(error),
          });
          throw new AuthorizationUndecidedError(error);
        }
        deps.logger?.warn("Authorization could not decide; refusing", {
          action: request.action,
          error_name: errorName(error),
        });
        [reason, effective_scopes, redact] = ["error", [], undefined];
      }
      const decision: AuthorizationDecision = redact
        ? {
            outcome: "redact",
            reason_code: reason,
            effective_scopes,
            redact: { view: "summary" },
            policy_version: POLICY_VERSION,
            decision_id,
          }
        : {
            outcome: reason === "ok" ? "allow" : "deny",
            reason_code: reason,
            effective_scopes,
            policy_version: POLICY_VERSION,
            decision_id,
            ...(cleanedUpAt && { cleaned_up_at: cleanedUpAt.toISOString() }),
          };
      const parsed = authorizationRequestSchema.safeParse(request);
      if (
        !decisions &&
        options?.record !== false &&
        accessAxisOf(request.action) !== null
      ) {
        // An access act takes effect only once recorded, so a policy
        // assembled without its log refuses every one.
        return refusedUnrecorded(decision);
      }
      if (
        !decisions ||
        options?.record === false ||
        (options?.record === "deny" && decision.outcome === "allow") ||
        !parsed.success
      ) {
        return decision;
      }
      const ordinary = !mustRecord(parsed.data, decision);
      try {
        await decisions.record({ request: parsed.data, decision, ordinary });
        return decision;
      } catch (error) {
        deps.logger?.warn("Authorization decision could not be recorded", {
          action: parsed.data.action,
          outcome: decision.outcome,
          error_name: errorName(error),
        });
        // A refusal stands unrecorded; what it would have granted is undecided.
        if (decision.outcome !== "deny" && deps.storageUnavailable?.(error)) {
          throw new AuthorizationUndecidedError(error);
        }
        return refusedUnrecorded(decision);
      }
    },
    async refuse(request, reason) {
      const decision: AuthorizationDecision = {
        outcome: "deny",
        reason_code: reason,
        effective_scopes: [],
        policy_version: POLICY_VERSION,
        decision_id: newDecisionId(),
      };
      const parsed = authorizationRequestSchema.safeParse(request);
      if (!decisions || !parsed.success) return decision;
      try {
        await decisions.record({ request: parsed.data, decision });
      } catch (error) {
        // A refusal stands unrecorded, as authorize's does.
        deps.logger?.warn("Authorization decision could not be recorded", {
          action: parsed.data.action,
          outcome: decision.outcome,
          error_name: errorName(error),
        });
      }
      return decision;
    },
  };
}

// A redact grants a summary, so an unrecorded one is refused too.
function refusedUnrecorded(
  decision: AuthorizationDecision,
): AuthorizationDecision {
  if (decision.outcome === "deny") return decision;
  const { redact: _summary, access, ...unrecorded } = decision;
  return {
    ...unrecorded,
    outcome: "deny",
    reason_code: "error",
    effective_scopes: [],
    ...(access && { access: { ...access, granted: null } }),
  };
}
