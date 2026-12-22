import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import {
  assignableRoles,
  type MemberTarget,
  managesMembers,
  memberActions,
  memberVerdict,
} from "./member-rules.ts";

const ACTOR = "019a0000-0000-7000-8000-0000000000a1";
const OTHER = "019a0000-0000-7000-8000-0000000000b1";

function target(
  role: WorkspaceRole,
  off: Partial<
    Pick<MemberTarget, "membershipDisabled" | "accountDisabled">
  > = {},
): MemberTarget {
  return {
    userId: OTHER,
    role,
    membershipDisabled: false,
    accountDisabled: false,
    ...off,
  };
}

describe("memberVerdict", () => {
  test("the managers are the policy's member.manage roles", () => {
    expect(["admin", "member"].filter(managesMembers)).toEqual(["admin"]);
  });

  test("an admin grants every role", () => {
    expect(assignableRoles()).toEqual(["admin", "member"]);
  });

  test("yourself comes first, whatever the action", () => {
    const self = { ...target("admin"), userId: ACTOR };
    expect(memberActions({ userId: ACTOR, role: "admin" }, self)).toEqual({
      change_role: {
        admin: { allowed: false, reason: "self_protected" },
        member: { allowed: false, reason: "self_protected" },
      },
      disable: { allowed: false, reason: "self_protected" },
      enable: { allowed: false, reason: "self_protected" },
    });
  });

  test("an admin changes and disables another admin like a member", () => {
    const admin = { userId: ACTOR, role: "admin" } as const;
    expect(memberActions(admin, target("admin"))).toEqual({
      change_role: {
        admin: { allowed: false, reason: "unchanged" },
        member: { allowed: true },
      },
      disable: { allowed: true },
      enable: { allowed: false, reason: "unchanged" },
    });
    expect(memberActions(admin, target("member")).change_role).toEqual({
      admin: { allowed: true },
      member: { allowed: false, reason: "unchanged" },
    });
  });

  test("the primary owner is neither demoted nor disabled", () => {
    const admin = { userId: ACTOR, role: "admin" } as const;
    const owner = { ...target("admin"), primaryOwner: true };
    expect(memberActions(admin, owner)).toEqual({
      change_role: {
        admin: { allowed: false, reason: "unchanged" },
        member: { allowed: false, reason: "primary_owner" },
      },
      disable: { allowed: false, reason: "primary_owner" },
      enable: { allowed: false, reason: "unchanged" },
    });
  });

  test("a member manages nobody", () => {
    expect(managesMembers("member")).toBe(false);
  });

  test("an admin may demote another admin: no count of admins is asked", () => {
    expect(
      memberVerdict({ userId: ACTOR, role: "admin" }, target("admin"), {
        kind: "change_role",
        role: "member",
      }),
    ).toEqual({ allowed: true });
  });

  test.each([
    [
      "membership off",
      { membershipDisabled: true },
      "member_disabled",
      { allowed: false, reason: "unchanged" },
      { allowed: true },
    ],
    [
      "account off",
      { accountDisabled: true },
      "account_disabled",
      { allowed: true },
      { allowed: false, reason: "account_disabled" },
    ],
    [
      "both off",
      { membershipDisabled: true, accountDisabled: true },
      "account_disabled",
      { allowed: false, reason: "unchanged" },
      { allowed: false, reason: "account_disabled" },
    ],
  ] as const)("%s", (_name, off, roleReason, disable, enable) => {
    const actions = memberActions(
      { userId: ACTOR, role: "admin" },
      target("member", off),
    );
    expect(actions.change_role.admin).toEqual({
      allowed: false,
      reason: roleReason,
    });
    expect(actions.disable).toEqual(disable);
    expect(actions.enable).toEqual(enable);
  });
});
