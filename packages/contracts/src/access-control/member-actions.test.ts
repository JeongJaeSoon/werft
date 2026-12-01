import { describe, expect, test } from "bun:test";
import {
  memberActionsSchema,
  updateMemberRequestSchema,
} from "./workspaces.ts";

const open = { allowed: true } as const;
const actions = (owner?: unknown) => ({
  change_role: {
    admin: open,
    member: open,
    ...(owner === undefined ? {} : { owner }),
  },
  disable: open,
  enable: open,
});

describe("the removed owner role in member actions", () => {
  test("may be absent or refused, never allowed", () => {
    const parses = (owner?: unknown) =>
      memberActionsSchema.safeParse(actions(owner)).success;
    expect(parses()).toBe(true);
    expect(parses({ allowed: false, reason: "owner_protected" })).toBe(true);
    // A v0.6.4 replica's answer on the caller's own row.
    expect(parses({ allowed: false, reason: "self_protected" })).toBe(true);
    expect(parses(open)).toBe(false);
  });

  test("cannot be asked for in a role change", () => {
    expect(updateMemberRequestSchema.safeParse({ role: "owner" }).success).toBe(
      false,
    );
  });
});
