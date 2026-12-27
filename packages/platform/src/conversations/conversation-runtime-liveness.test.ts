import { describe, expect, test } from "bun:test";
import { hasRuntimeEnded } from "./conversation-runtime-liveness.ts";

const AT = new Date("2026-12-27T09:00:00.000Z");

describe("a runtime that ended as it should have", () => {
  test.each([
    ["left", 0, true],
    ["reenrolled", 0, true],
    ["left", 1, false],
    ["reenrolled", 1, false],
    ["operator", 0, false],
    ["misuse", 0, false],
    [null, 0, false],
  ])("taken back as %s, holding %i turns: %s", (revokeReason, held, ended) => {
    expect(hasRuntimeEnded({ revokedAt: AT, revokeReason }, held)).toBe(ended);
  });

  test("is never one whose token was not taken back", () => {
    for (const revokeReason of [null, "left", "reenrolled"])
      expect(hasRuntimeEnded({ revokedAt: null, revokeReason }, 0)).toBe(false);
  });
});
