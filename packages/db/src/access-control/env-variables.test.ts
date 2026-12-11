import { describe, expect, test } from "bun:test";
import { UNREADABLE_ENV_START } from "../sessions/env-start-purge.ts";
import { plainEnvOf } from "./env-variables.ts";

const CAPTURED = "2026-11-08T00:00:00.000Z";

const plain = (name: string, value: string) => ({
  name,
  scope: "agent",
  kind: "plain",
  version: 1,
  value,
});
const secret = {
  name: "A_SECRET",
  scope: "workspace",
  kind: "secret",
  version: 3,
};
const snapshot = (entries: unknown[], over: Record<string, unknown> = {}) => ({
  entries,
  skipped: [],
  captured_at: CAPTURED,
  ...over,
});

describe("the plain values a session's variable snapshot held", () => {
  test("are read by name, and a field a later build added is let through", () => {
    const entries = [plain("API_URL", "https://example.invalid"), secret];
    const held = { API_URL: "https://example.invalid" };
    expect(plainEnvOf(snapshot(entries))).toEqual(held);
    expect(plainEnvOf(snapshot(entries, { later: 1 }))).toEqual(held);
  });

  test("a session without a snapshot, or with secrets only, held none", () => {
    expect(plainEnvOf(null)).toBeUndefined();
    expect(plainEnvOf(undefined)).toBeUndefined();
    expect(plainEnvOf(snapshot([]))).toBeUndefined();
    expect(plainEnvOf(snapshot([secret]))).toBeUndefined();
  });

  test.each([
    ["not an object", "nope"],
    [
      "entries is not a list",
      { entries: "nope", skipped: [], captured_at: CAPTURED },
    ],
    ["no captured_at", { entries: [plain("A_ONE", "v")], skipped: [] }],
    [
      "captured_at is not a time",
      snapshot([plain("A_ONE", "v")], { captured_at: "soon" }),
    ],
    [
      "no skipped list",
      { entries: [plain("A_ONE", "v")], captured_at: CAPTURED },
    ],
    ["an entry is a scalar", snapshot([plain("A_ONE", "v"), "bad"])],
    ["an entry has no name", snapshot([{ ...plain("A_ONE", "v"), name: 7 }])],
    [
      "an entry has an unknown scope",
      snapshot([{ ...plain("A_ONE", "v"), scope: "session" }]),
    ],
    [
      "an entry has version 0",
      snapshot([{ ...plain("A_ONE", "v"), version: 0 }]),
    ],
    [
      "an entry has an unknown kind",
      snapshot([{ ...plain("A_ONE", "v"), kind: "other" }]),
    ],
    [
      "a plain entry lost its value",
      snapshot([{ name: "A_ONE", scope: "agent", kind: "plain", version: 1 }]),
    ],
    [
      "a secret entry holds a value",
      snapshot([plain("A_ONE", "v"), { ...secret, value: "kept-by-mistake" }]),
    ],
    ["what the purge leaves", UNREADABLE_ENV_START],
  ])("a snapshot this build cannot read gives none: %s", (_why, stored) => {
    expect(plainEnvOf(stored)).toBeUndefined();
  });
});
