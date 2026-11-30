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
// are then: the issuer's live role in the link's workspace, the target's role
// there, and whether the target owns another workspace.
describe("password reset link verdict truth table", () => {
  test.each([
    ["owner", "member", false, null],
    ["owner", "admin", false, null],
    // A member made an owner since: owners reset owners, so the link stands.
    ["owner", "owner", false, null],
    ["owner", "member", true, "target"],
    ["owner", "owner", true, "target"],
    // The issuer demoted, or no longer a live member of the workspace.
    ["admin", "member", false, "issuer"],
    ["member", "member", false, "issuer"],
    [null, "member", false, "issuer"],
    [null, "member", true, "issuer"],
  ] as const)(
    "issuer %s, target %s, owns elsewhere %s → %s",
    (issuer, role, ownsElsewhere, expected) => {
      expect(passwordResetVerdict(issuer, { role, ownsElsewhere })).toBe(
        expected,
      );
    },
  );
});
