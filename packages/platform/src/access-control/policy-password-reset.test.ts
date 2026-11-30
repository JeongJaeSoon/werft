import { describe, expect, test } from "bun:test";
import {
  passwordResetIssueDenial,
  passwordResetVerdict,
} from "./member-rules.ts";

describe("password reset issue policy truth table", () => {
  test.each([
    ["owner", "target", null],
    ["owner", "actor", "self_protected"],
    ["admin", "target", "owner_required"],
    ["admin", "actor", "owner_required"],
    ["member", "target", "owner_required"],
    ["member", "actor", "owner_required"],
  ] as const)("%s → %s", (role, targetUserId, expected) => {
    expect(
      passwordResetIssueDenial({ userId: "actor", role }, targetUserId),
    ).toBe(expected);
  });
});

// Asked when a link is issued and again when it is used, on the rows as they
// are then: the issuer's live role in the link's workspace, and whether the
// target owns another workspace. The target's role in the link's workspace
// is not asked: a member made an owner since is still an owner's to reset.
describe("password reset link verdict truth table", () => {
  test.each([
    ["owner", false, null],
    ["owner", true, "target"],
    // The issuer demoted, or no longer a live member of the workspace.
    ["admin", false, "issuer"],
    ["member", false, "issuer"],
    [null, false, "issuer"],
    [null, true, "issuer"],
  ] as const)(
    "issuer %p, target owns elsewhere %p → %p",
    (issuer, ownsElsewhere, expected) => {
      expect(passwordResetVerdict(issuer, { ownsElsewhere })).toBe(expected);
    },
  );
});
