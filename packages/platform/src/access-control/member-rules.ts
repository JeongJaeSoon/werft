import {
  type MemberActions,
  type MemberVerdict,
  WORKSPACE_ROLE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { MANAGEMENT_ROLES } from "./policy.ts";

/**
 * Who may do what to a member of the workspace: the one place the rule lives.
 * The stores call it on the rows they locked, and the member list calls it on
 * the rows it read, so what a row offers is what a write accepts.
 *
 * No count of the workspace's admins goes in. With yourself refused and every
 * change made by a live admin, the actor of any change to an admin is another
 * live admin, so the target is never the last one. Only two admins demoting or
 * disabling each other at once get there, and the write sees that under its
 * row locks (`last_admin`); a constraint trigger refuses the same at commit.
 */

export const MEMBER_MANAGER_ROLES: readonly WorkspaceRole[] =
  MANAGEMENT_ROLES["member.manage"] ?? [];

export function managesMembers(role: string): boolean {
  return (MEMBER_MANAGER_ROLES as readonly string[]).includes(role);
}

/** The roles an invite from a manager may carry, in the contract's order. */
export function assignableRoles(): WorkspaceRole[] {
  return [...WORKSPACE_ROLE_VALUES];
}

export type MemberActor = { userId: string; role: WorkspaceRole };

export function passwordResetIssueDenial(
  actor: MemberActor,
  targetUserId: string,
): "admin_required" | "self_protected" | null {
  if (!managesMembers(actor.role)) return "admin_required";
  // A stolen session must not issue a link that replaces its own password.
  if (actor.userId === targetUserId) return "self_protected";
  return null;
}

/**
 * Whether a reset link from an issuer whose live role in the link's workspace
 * is `issuerRole` (null: none) may reset a live member of it. Issuing and
 * spending both ask it on the rows they read, so a link dies when either side
 * changes into what the issuer could no longer reset. The target's own role
 * there does not count: an admin resets anyone in the workspace, admins too.
 */
export function passwordResetVerdict(
  issuerRole: WorkspaceRole | null,
  target: {
    /** A live admin of another workspace: accounts are global, this power is not. */
    adminElsewhere: boolean;
    /** Of any workspace. A link would let an admin sign in as them. */
    primaryOwner: boolean;
  },
): "issuer" | "target" | "primary_owner" | null {
  if (issuerRole === null || !managesMembers(issuerRole)) return "issuer";
  if (target.adminElsewhere) return "target";
  return target.primaryOwner ? "primary_owner" : null;
}

export type MemberTarget = {
  userId: string;
  role: WorkspaceRole;
  membershipDisabled: boolean;
  /** Suspended account-wide; a membership change cannot bring them back. */
  accountDisabled: boolean;
  /** The stores leave it out: they ask under their own locks. */
  primaryOwner?: boolean;
};

export type MemberAction =
  | { kind: "change_role"; role: WorkspaceRole }
  | { kind: "disable" }
  | { kind: "enable" };

const ALLOWED: MemberVerdict = { allowed: true };
const refused = (reason: Exclude<MemberVerdict, { allowed: true }>["reason"]) =>
  ({ allowed: false, reason }) as const;

/** The actor is a live manager of the workspace; callers check that first. */
export function memberVerdict(
  actor: MemberActor,
  target: MemberTarget,
  action: MemberAction,
): MemberVerdict {
  // Turning yourself off would also end the session making the change.
  if (actor.userId === target.userId) return refused("self_protected");
  switch (action.kind) {
    case "change_role":
      if (target.accountDisabled) return refused("account_disabled");
      if (target.membershipDisabled) return refused("member_disabled");
      if (target.role === action.role) return refused("unchanged");
      // They are an admin, so another role is a demotion.
      return target.primaryOwner ? refused("primary_owner") : ALLOWED;
    case "disable":
      if (target.membershipDisabled) return refused("unchanged");
      return target.primaryOwner ? refused("primary_owner") : ALLOWED;
    case "enable":
      if (target.accountDisabled) return refused("account_disabled");
      return target.membershipDisabled ? ALLOWED : refused("unchanged");
  }
}

export function memberActions(
  actor: MemberActor,
  target: MemberTarget,
): MemberActions {
  const changeTo = (role: WorkspaceRole) =>
    memberVerdict(actor, target, { kind: "change_role", role });
  return {
    change_role: {
      admin: changeTo("admin"),
      member: changeTo("member"),
    },
    disable: memberVerdict(actor, target, { kind: "disable" }),
    enable: memberVerdict(actor, target, { kind: "enable" }),
  };
}
