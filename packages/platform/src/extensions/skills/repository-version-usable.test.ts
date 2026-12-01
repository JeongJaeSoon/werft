import { describe, expect, test } from "bun:test";
import { repositoryVersionUsable } from "./repository-version-usable.ts";

const GATE = {
  digest: "d".repeat(64),
  baselineId: null,
  generation: 1,
  grantId: "grant",
  treeSha: "t".repeat(40),
  commit: "c".repeat(40),
  at: new Date(0),
  warnings: [],
  notices: [],
};
const version = (
  over: Partial<Parameters<typeof repositoryVersionUsable>[0]> = {},
): Parameters<typeof repositoryVersionUsable>[0] => ({
  review: "approved",
  archivedAt: null,
  reviewedBy: "manager",
  gate: GATE,
  gateAutoApproved: false,
  current: false,
  ...over,
});

describe("which of a registered repository's versions may be used", () => {
  test("one a manager approved with the gate's record, current or not", () => {
    expect(repositoryVersionUsable(version())).toBe(true);
    expect(repositoryVersionUsable(version({ current: true }))).toBe(true);
  });

  test("never one waiting, rejected, closed or archived", () => {
    for (const review of ["pending", "rejected", "superseded"] as const)
      expect(repositoryVersionUsable(version({ review }))).toBe(false);
    expect(repositoryVersionUsable(version({ archivedAt: new Date(0) }))).toBe(
      false,
    );
  });

  test("approved with no gate's record, or no manager, only while it stays the current version it was before managers approved", () => {
    expect(repositoryVersionUsable(version({ gate: null }))).toBe(false);
    expect(repositoryVersionUsable(version({ reviewedBy: null }))).toBe(false);
    const auto = version({
      reviewedBy: null,
      gate: null,
      gateAutoApproved: true,
    });
    expect(repositoryVersionUsable({ ...auto, current: true })).toBe(true);
    expect(repositoryVersionUsable(auto)).toBe(false);
    expect(
      repositoryVersionUsable({
        ...auto,
        gateAutoApproved: false,
        current: true,
      }),
    ).toBe(false);
  });

  test("a pin made before managers approved keeps its content while it waits again or is closed, not once a manager rejects or archives it", () => {
    const pin = { pinnedBeforeApproval: true };
    const earlier = version({ reviewedBy: null, gate: null });
    for (const review of ["approved", "pending", "superseded"] as const)
      expect(repositoryVersionUsable({ ...earlier, review }, pin)).toBe(true);
    expect(
      repositoryVersionUsable({ ...earlier, review: "rejected" }, pin),
    ).toBe(false);
    expect(
      repositoryVersionUsable({ ...earlier, archivedAt: new Date(0) }, pin),
    ).toBe(false);
  });
});
