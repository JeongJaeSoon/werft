import {
  type ListDepartedRequesterSessionsResponse,
  type ListTakeoversQuery,
  type ListTakeoversResponse,
  type MemberView,
  TAKEOVER_LIST_LIMIT,
  type TakeOverSessionResponse,
} from "@werft-ai/contracts";
import type { SessionShareStore } from "../sessions/ports/session-share-store.ts";
import { memberView } from "./invite-service.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  AccessEffects,
  AccessScope,
  MemberStore,
} from "./ports/member-store.ts";
import { managingWrite, requirePermitted } from "./require-permitted.ts";
import {
  ACTOR_INACTIVE,
  EMERGENCY_ADMIN,
  NOT_FOUND,
  PRIMARY_OWNER,
  SessionServiceError,
} from "./service-errors.ts";

const REFUSALS = {
  not_found: NOT_FOUND,
  last_admin: () =>
    new SessionServiceError(
      "LAST_ADMIN",
      "The workspace must keep at least one live admin",
    ),
  emergency_admin: EMERGENCY_ADMIN,
  primary_owner: PRIMARY_OWNER,
  elsewhere: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "The account also belongs to a workspace this principal does not manage",
    ),
  self_protected: () =>
    new SessionServiceError(
      "SELF_PROTECTED",
      "A manager cannot change their own access",
    ),
  account_disabled: () =>
    new SessionServiceError(
      "ACCOUNT_DISABLED",
      "The account is suspended; lift the suspension instead",
    ),
  actor_inactive: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "This principal no longer manages the workspace's members",
    ),
  not_awaiting: () =>
    new SessionServiceError(
      "REQUEST_STALE",
      "Session is not awaiting a takeover",
    ),
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, () => SessionServiceError>> = {},
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])();
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

/** `receiptId` and `effects` are null when the state was already as asked. */
export type AccessChange = {
  member: MemberView;
  receiptId: string | null;
  effects: AccessEffects | null;
};

export function createMemberService(deps: {
  authorization: AuthorizationPolicy;
  store: MemberStore;
  sessions: Pick<SessionShareStore, "privateChannels">;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  function personOf(caller: Caller): string {
    const userId = caller.actor?.userId;
    if (!userId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "This principal does not hold member.manage",
      );
    }
    return userId;
  }

  async function setAccess(
    caller: Caller,
    input: {
      scope: AccessScope;
      userId: string;
      disabled: boolean;
      reason: string | null;
    },
  ): Promise<AccessChange> {
    const receiptId = newId();
    // From here the store keeps the decision, whatever it answers.
    const { actor, decision } = await managingWrite(authorization, caller);
    const result = await store.setAccess({
      decision,
      actor,
      userId: input.userId.toLowerCase(),
      scope: input.scope,
      disabled: input.disabled,
      reason: input.reason,
      receiptId,
    });
    const done = accepted(result);
    return done.outcome === "unchanged"
      ? { member: memberView(done.member), receiptId: null, effects: null }
      : {
          member: memberView(done.member),
          receiptId: done.receiptId,
          effects: done.effects,
        };
  }

  const access =
    (scope: AccessScope, disabled: boolean) =>
    (caller: Caller, userId: string, reason: string | null = null) =>
      setAccess(caller, { scope, userId, disabled, reason });

  return {
    disableMember: access("membership", true),
    enableMember: access("membership", false),
    disableUser: access("account", true),
    enableUser: access("account", false),

    async listTakeovers(
      caller: Caller,
      query: ListTakeoversQuery = {},
    ): Promise<ListTakeoversResponse> {
      await requirePermitted(authorization, caller, "member.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const { items, total } = await store.listAwaitingTakeover(
        caller.ownerId,
        TAKEOVER_LIST_LIMIT,
        {
          ...(query.agent_id === undefined ? {} : { agentId: query.agent_id }),
          ...(query.session_id === undefined
            ? {}
            : { sessionId: query.session_id }),
        },
      );
      return {
        total,
        items: items.map((row) => ({
          session_id: row.sessionId,
          agent_id: row.agentId,
          departed_user_id: row.departedUserId,
          status: row.status,
          created_at: row.createdAt.toISOString(),
          takeover_required_at: row.takeoverRequiredAt.toISOString(),
        })),
      };
    },

    /**
     * For an agent's admins and the workspace's: the sessions of the agent
     * that go on without the person who asked for them.
     */
    async listDepartedRequesterSessions(
      caller: Caller,
      rawAgentId: string,
    ): Promise<ListDepartedRequesterSessionsResponse> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      });
      const seen = await authorization.privateChannelsOf?.(
        caller.subject,
        caller.ownerId,
      );
      const page = await store.listDepartedRequesterSessions({
        workspaceId: caller.ownerId,
        agentId,
        // A person alone gets here, so no key stands behind the viewer.
        viewer: {
          userId: caller.actor?.userId ?? null,
          apiKeyId: null,
          agentIds: seen?.agentIds ?? [],
          privateChannels: seen?.conversationIds ?? [],
        },
        limit: TAKEOVER_LIST_LIMIT,
      });
      // A manager is allowed whatever the id names.
      if (page === null) throw NOT_FOUND();
      return {
        total: page.total,
        items: page.items.map((row) => ({
          session_id: row.sessionId,
          created_at: row.createdAt.toISOString(),
          departed_user: {
            id: row.departedUserId,
            display_name: row.departedDisplayName,
          },
        })),
        ...(seen?.pending ? { private_channels_pending: true as const } : {}),
      };
    },

    async takeOverSession(
      caller: Caller,
      sessionId: string,
      // Required by the policy when the session is outside the caller's
      // share; it then rides on the decision and the receipt.
      justification: string | null = null,
    ): Promise<TakeOverSessionResponse> {
      // A private channel's session goes to whoever in its channel may write to
      // it; anyone else, an owner included, finds no such session.
      const inChannel =
        (await deps.sessions.privateChannels(caller.ownerId, sessionId))
          .length > 0;
      await requirePermitted(
        authorization,
        caller,
        inChannel ? "session.submit" : "member.manage",
        { kind: "session", id: sessionId },
        inChannel ? undefined : (justification ?? undefined),
      );
      const result = await store.takeOver({
        principal: caller,
        workspaceId: caller.ownerId,
        sessionId,
        newRequesterId: personOf(caller),
        justification: inChannel ? null : justification,
      });
      const { receiptId } = accepted(result, {
        actor_inactive: ACTOR_INACTIVE,
      });
      return { receipt_id: receiptId, receipt_status: "succeeded" };
    },
  };
}

export type MemberService = ReturnType<typeof createMemberService>;
