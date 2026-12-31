import {
  INVITE_ADDRESS_STAYS,
  INVITE_ALREADY_MEMBER,
  INVITE_LIST_LIMIT,
  INVITE_TTL_DAYS,
  type Invite,
  type ListMembersQuery,
  type ListMembersResponse,
  type MemberView,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { assignableRoles, memberActions } from "./member-rules.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  ActingManager,
  InviteRecord,
  InviteStore,
  MemberRecord,
} from "./ports/identity-store.ts";
import { managingWrite, requirePermitted } from "./require-permitted.ts";
import {
  COMPANY_ACCOUNT,
  EMERGENCY_LOGIN,
  NOT_FOUND,
  PRIMARY_OWNER,
  SessionServiceError,
} from "./service-errors.ts";

export const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;

export function inviteView(row: InviteRecord): Invite {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    email: row.email,
    role: row.role,
    invited_by: row.invitedBy,
    status: row.status,
    expires_at: row.expiresAt.toISOString(),
    accepted_at: row.acceptedAt?.toISOString() ?? null,
    revoked_at: row.revokedAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

export function memberView(row: MemberRecord): MemberView {
  return {
    user_id: row.userId,
    email: row.email,
    display_name: row.displayName,
    role: row.role,
    disabled_at: row.disabledAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

// What each refusal an invite store answers becomes, whichever write
// answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  actor_inactive: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "This principal no longer manages the members of the workspace",
    ),
  already_member: () =>
    new SessionServiceError(
      "ALREADY_EXISTS",
      "This email already belongs to a member of the workspace",
      undefined,
      { field: "email", reason_code: INVITE_ALREADY_MEMBER },
    ),
  company_account_off: COMPANY_ACCOUNT,
  // The name goes only to whoever may read the member list: `member.manage` is
  // what both ask for.
  address_stays: ({ name }: { outcome: string; name?: string }) =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "This address stays with an account of the workspace; turn that one on if it is the same person, or invite another address",
      undefined,
      { reason_code: INVITE_ADDRESS_STAYS, member_name: name ?? "" },
    ),
  accepted: () =>
    new SessionServiceError("INVITE_USED", "The invite was already accepted"),
  last_owner: () =>
    new SessionServiceError(
      "LAST_OWNER",
      "The workspace must keep at least one owner who can sign in",
    ),
  emergency_login: EMERGENCY_LOGIN,
  primary_owner: PRIMARY_OWNER,
  self_protected: () =>
    new SessionServiceError(
      "SELF_PROTECTED",
      "A manager cannot change their own role",
    ),
  member_disabled: () =>
    new SessionServiceError(
      "MEMBER_DISABLED",
      "The membership is disabled; enable it first",
    ),
  account_disabled: () =>
    new SessionServiceError(
      "ACCOUNT_DISABLED",
      "The account is suspended; lift the suspension first",
    ),
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function passed<R extends { outcome: string }>(
  result: R,
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    throw REFUSALS[result.outcome as Refusal](result);
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

/**
 * Invites and roles. Every entry point asks the policy for
 * `member.manage` first, so which roles may manage members is the policy's
 * table, not this file's. The member rules (yourself, the last owner, the
 * primary owner) are the store's to say: it reads both roles inside the
 * change's transaction, and keeps a write's decision there.
 */
export function createInviteService(deps: {
  authorization: AuthorizationPolicy;
  store: InviteStore;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  async function actingManager(caller: Caller): Promise<ActingManager> {
    await requirePermitted(authorization, caller, "member.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    const userId = caller.actor?.userId;
    const workspaceId = caller.actor?.workspaceId;
    if (!userId || !workspaceId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "This principal does not hold member.manage",
      );
    }
    return { principal: caller, workspaceId, userId };
  }

  return {
    async issueInvite(
      caller: Caller,
      input: { email: string; role: WorkspaceRole; tokenHash: Uint8Array },
    ): Promise<InviteRecord> {
      const id = newId();
      const receiptId = newId();
      const { actor, decision } = await managingWrite(authorization, caller);
      return passed(
        await store.createInvite({
          decision,
          id,
          actor,
          email: input.email,
          role: input.role,
          tokenHash: input.tokenHash,
          ttlMs: INVITE_TTL_MS,
          receiptId,
        }),
      ).invite;
    },

    async listInvites(caller: Caller): Promise<Invite[]> {
      const actor = await actingManager(caller);
      const rows = await store.listInvites(
        actor.workspaceId,
        INVITE_LIST_LIMIT,
      );
      return rows.map(inviteView);
    },

    async revokeInvite(caller: Caller, inviteId: string): Promise<void> {
      const receiptId = newId();
      const { actor, decision } = await managingWrite(authorization, caller);
      passed(
        await store.revokeInvite({ decision, id: inviteId, actor, receiptId }),
      );
    },

    async listMembers(
      caller: Caller,
      query: ListMembersQuery,
    ): Promise<ListMembersResponse> {
      const actor = await actingManager(caller);
      const principal = caller.subject.principal;
      // member.manage is never an API key's, so the caller is a person.
      if (principal?.kind !== "user") {
        throw new SessionServiceError(
          "FORBIDDEN",
          "This principal does not hold member.manage",
        );
      }
      const page = await store.listMembers(actor.workspaceId, query);
      const viewer = { userId: actor.userId, role: principal.role };
      return {
        ...page,
        items: page.items.map((row) => ({
          ...memberView(row),
          primary_owner: row.primaryOwner,
          actions: memberActions(viewer, {
            ...row,
            blocked: row.blockedAt !== null,
            companyAccountOff: row.offAtProvider !== null,
          }),
          blocked_at: row.blockedAt?.toISOString() ?? null,
          company_account: {
            ended_by: row.endedByProvider,
            off_at: row.offAtProvider,
            new_account: row.newCompanyAccount,
            unlinked_from: row.unlinkedFromProvider,
            to_connect: row.toConnect,
            way_in: row.wayBackIn,
          },
          token_revocations: row.tokenRevocations,
          assigned_agents: row.assignedAgents,
          teams: row.teams,
          last_active_at: row.lastActiveAt?.toISOString() ?? null,
        })),
        assignable_roles: assignableRoles(),
      };
    },

    async changeMemberRole(
      caller: Caller,
      userId: string,
      role: WorkspaceRole,
    ): Promise<MemberView> {
      const receiptId = newId();
      const { actor, decision } = await managingWrite(authorization, caller);
      const result = passed(
        await store.changeMemberRole({
          decision,
          userId,
          role,
          actor,
          receiptId,
        }),
      );
      return memberView(result.member);
    },
  };
}

export type InviteService = ReturnType<typeof createInviteService>;
