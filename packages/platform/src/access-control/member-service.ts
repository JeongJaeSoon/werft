import {
  COMPANY_ACCOUNT_CHANGED,
  FROZEN_SESSION_LIST_LIMIT,
  type ListDepartedRequesterSessionsResponse,
  type ListFrozenSessionsResponse,
  type MemberDeparture,
  type MemberView,
} from "@werft-ai/contracts";
import { memberView } from "./invite-service.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  AccessEffects,
  AccessScope,
  MemberStore,
} from "./ports/member-store.ts";
import { managingWrite, requirePermitted } from "./require-permitted.ts";
import {
  COMPANY_ACCOUNT,
  EMERGENCY_LOGIN,
  NOT_FOUND,
  PRIMARY_OWNER,
  SessionServiceError,
} from "./service-errors.ts";

const REFUSALS = {
  not_found: NOT_FOUND,
  last_owner: () =>
    new SessionServiceError(
      "LAST_OWNER",
      "The workspace must keep at least one owner who can sign in",
    ),
  emergency_login: EMERGENCY_LOGIN,
  primary_owner: PRIMARY_OWNER,
  company_account_off: COMPANY_ACCOUNT,
  company_account_changed: () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "Whether a new company account is taken for theirs is not as the request says; read the member again",
      undefined,
      { reason_code: COMPANY_ACCOUNT_CHANGED },
    ),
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
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    throw REFUSALS[result.outcome as Refusal]();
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
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  async function setAccess(
    caller: Caller,
    input: {
      scope: AccessScope;
      userId: string;
      disabled: boolean;
      reason: string | null;
      newCompanyAccount: boolean;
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
      ...(!input.disabled && { newCompanyAccount: input.newCompanyAccount }),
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
    (
      caller: Caller,
      userId: string,
      reason: string | null = null,
      newCompanyAccount = false,
    ) =>
      setAccess(caller, { scope, userId, disabled, reason, newCompanyAccount });

  return {
    disableMember: access("membership", true),
    enableMember: access("membership", false),
    disableUser: access("account", true),
    enableUser: access("account", false),

    /** What the team is left with to see to, before the member is disabled. */
    async getDeparture(
      caller: Caller,
      userId: string,
    ): Promise<MemberDeparture> {
      await requirePermitted(authorization, caller, "member.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const left = await store.departureOf(
        caller.ownerId,
        userId.toLowerCase(),
      );
      if (left === null) throw NOT_FOUND();
      return {
        agents_without_manager: left.agentsWithoutManager,
        pending_invites: left.pendingInvites,
      };
    },

    /** Lets a member whose sign-ins were blocked sign in again. */
    async unblockMember(
      caller: Caller,
      userId: string,
    ): Promise<{ member: MemberView; receipt_id: string | null }> {
      const receiptId = newId();
      const { actor, decision } = await managingWrite(authorization, caller);
      const done = accepted(
        await store.unblock({ decision, actor, userId, receiptId }),
      );
      return {
        member: memberView(done.member),
        receipt_id: done.outcome === "changed" ? done.receiptId : null,
      };
    },

    /** The caller cut off at the service a token Werft could not revoke. */
    async confirmTokenRevoked(
      caller: Caller,
      userId: string,
      revocationId: string,
    ): Promise<{ receipt_id: string }> {
      const receiptId = newId();
      const { actor, decision } = await managingWrite(authorization, caller);
      accepted(
        await store.confirmTokenRevoked({
          decision,
          actor,
          userId,
          revocationId,
          receiptId,
        }),
      );
      return { receipt_id: receiptId };
    },

    async listFrozenSessions(
      caller: Caller,
    ): Promise<ListFrozenSessionsResponse> {
      await requirePermitted(authorization, caller, "member.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const { items, total } = await store.listFrozenSessions(
        caller.ownerId,
        FROZEN_SESSION_LIST_LIMIT,
      );
      return {
        total,
        items: items.map((row) => ({
          session_id: row.sessionId,
          agent_id: row.agentId,
          departed_user_id: row.departedUserId,
          status: row.status,
          admission_state: row.admissionState,
          revision: row.revision,
          created_at: row.createdAt.toISOString(),
          frozen_at: row.frozenAt.toISOString(),
          open_pull_requests: row.openPullRequests,
        })),
      };
    },

    /**
     * For the people of an agent's teams and the workspace's owners: the
     * sessions of the agent that go on without the person who asked for them.
     */
    async listDepartedRequesterSessions(
      caller: Caller,
      rawAgentId: string,
    ): Promise<ListDepartedRequesterSessionsResponse> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "launch_record.read", {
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
          ...(seen?.guest && { guest: seen.guest }),
        },
        limit: FROZEN_SESSION_LIST_LIMIT,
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
      };
    },
  };
}

export type MemberService = ReturnType<typeof createMemberService>;
