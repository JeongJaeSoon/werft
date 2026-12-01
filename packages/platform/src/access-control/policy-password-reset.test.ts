import { describe, expect, test } from "bun:test";
import {
  passwordResetIssueDenial,
  passwordResetVerdict,
} from "./member-rules.ts";

describe("password reset issue policy truth table", () => {
  test.each([
    ["admin", "target", null],
    ["admin", "actor", "self_protected"],
    ["member", "target", "admin_required"],
    ["member", "actor", "admin_required"],
  ] as const)("%s → %s", (role, targetUserId, expected) => {
    expect(
      passwordResetIssueDenial({ userId: "actor", role }, targetUserId),
    ).toBe(expected);
  });
});

// Asked when a link is issued and again when it is used, on the rows as they
// are then: the issuer's live role in the link's workspace, and whether the
// target administers another workspace. The target's role in the link's
// workspace is not asked: a member made an admin since is still an admin's to
// reset.
describe("password reset link verdict truth table", () => {
  test.each([
    ["admin", false, null],
    ["admin", true, "target"],
    // The issuer demoted, or no longer a live member of the workspace.
    ["member", false, "issuer"],
    [null, false, "issuer"],
    [null, true, "issuer"],
  ] as const)(
    "issuer %p, target administers elsewhere %p → %p",
    (issuer, adminElsewhere, expected) => {
      expect(passwordResetVerdict(issuer, { adminElsewhere })).toBe(expected);
    },
  );
});
