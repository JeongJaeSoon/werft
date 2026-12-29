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
    Pick<MemberTarget, "membershipDisabled" | "accountDisabled" | "blocked">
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
    expect(["owner", "member"].filter(managesMembers)).toEqual(["owner"]);
  });

  test("an owner grants every role", () => {
    expect(assignableRoles()).toEqual(["owner", "member"]);
  });

  test("yourself comes first, whatever the action", () => {
    const self = { ...target("owner"), userId: ACTOR };
    expect(memberActions({ userId: ACTOR, role: "owner" }, self)).toEqual({
      change_role: {
        owner: { allowed: false, reason: "self_protected" },
        member: { allowed: false, reason: "self_protected" },
      },
      disable: { allowed: false, reason: "self_protected" },
      enable: { allowed: false, reason: "self_protected" },
      unblock: { allowed: false, reason: "self_protected" },
    });
  });

  test.each([
    [{ blocked: true }, true],
    [{ blocked: false }, false],
    [{ blocked: true, membershipDisabled: true }, false],
    [{ blocked: true, accountDisabled: true }, false],
  ])("a member %o can be unblocked: %p", (off, allowed) => {
    expect(
      memberVerdict({ userId: ACTOR, role: "owner" }, target("owner", off), {
        kind: "unblock",
      }).allowed,
    ).toBe(allowed);
  });

  test("an owner changes and disables another owner like a member", () => {
    const admin = { userId: ACTOR, role: "owner" } as const;
    expect(memberActions(admin, target("owner"))).toEqual({
      change_role: {
        owner: { allowed: false, reason: "unchanged" },
        member: { allowed: true },
      },
      disable: { allowed: true },
      enable: { allowed: false, reason: "unchanged" },
      unblock: { allowed: false, reason: "unchanged" },
    });
    expect(memberActions(admin, target("member")).change_role).toEqual({
      owner: { allowed: true },
      member: { allowed: false, reason: "unchanged" },
    });
  });

  test("the primary owner is neither demoted nor disabled", () => {
    const admin = { userId: ACTOR, role: "owner" } as const;
    const owner = { ...target("owner"), primaryOwner: true };
    expect(memberActions(admin, owner)).toEqual({
      change_role: {
        owner: { allowed: false, reason: "unchanged" },
        member: { allowed: false, reason: "primary_owner" },
      },
      disable: { allowed: false, reason: "primary_owner" },
      enable: { allowed: false, reason: "unchanged" },
      unblock: { allowed: false, reason: "unchanged" },
    });
  });

  test("a member manages nobody", () => {
    expect(managesMembers("member")).toBe(false);
  });

  test("an owner may demote another owner: no count of owners is asked", () => {
    expect(
      memberVerdict({ userId: ACTOR, role: "owner" }, target("owner"), {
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
      { userId: ACTOR, role: "owner" },
      target("member", off),
    );
    expect(actions.change_role.owner).toEqual({
      allowed: false,
      reason: roleReason,
    });
    expect(actions.disable).toEqual(disable);
    expect(actions.enable).toEqual(enable);
  });
});
