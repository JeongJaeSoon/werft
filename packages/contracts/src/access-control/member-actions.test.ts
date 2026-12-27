import { describe, expect, test } from "bun:test";
import {
  memberActionsSchema,
  updateMemberRequestSchema,
} from "./workspaces.ts";

const open = { allowed: true } as const;
const actions = (admin?: unknown) => ({
  change_role: {
    owner: open,
    member: open,
    ...(admin === undefined ? {} : { admin }),
  },
  disable: open,
  enable: open,
});

describe("the removed admin role in member actions", () => {
  test("has no verdict, not even a refused one", () => {
    const parses = (admin?: unknown) =>
      memberActionsSchema.safeParse(actions(admin)).success;
    expect(parses()).toBe(true);
    expect(parses({ allowed: false, reason: "self_protected" })).toBe(false);
    expect(parses(open)).toBe(false);
  });

  test("cannot be asked for in a role change", () => {
    expect(updateMemberRequestSchema.safeParse({ role: "admin" }).success).toBe(
      false,
    );
  });
});
