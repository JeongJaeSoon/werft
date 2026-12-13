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
const snapshot = (entries: unknown[], over: Record<string, unknown> = {}) => ({
  entries,
  skipped: [],
  captured_at: CAPTURED,
  ...over,
});

// What the memory masking reads of a copy an earlier build stored.
describe("plainEnvOf", () => {
  test("gives the plain values by name, and none for a session without a copy", () => {
    expect(
      plainEnvOf(snapshot([plain("A_ONE", "1"), plain("B_TWO", "2")])),
    ).toEqual({ A_ONE: "1", B_TWO: "2" });
    expect(plainEnvOf(null)).toBeUndefined();
    expect(plainEnvOf(snapshot([]))).toBeUndefined();
  });

  test("a field a later build adds is let through", () => {
    expect(plainEnvOf(snapshot([plain("A_ONE", "1")], { later: 1 }))).toEqual({
      A_ONE: "1",
    });
  });

  test("a secret entry holds no value and gives none", () => {
    const secret = { name: "A_SECRET", scope: "workspace", kind: "secret" };
    expect(
      plainEnvOf(snapshot([{ ...secret, version: 3 }, plain("A_ONE", "1")])),
    ).toEqual({ A_ONE: "1" });
  });

  test.each([
    ["not an object", "nope"],
    ["no captured_at", { entries: [], skipped: [] }],
    ["an entry has no scope", snapshot([{ name: "A_ONE", kind: "plain" }])],
    [
      "a secret entry holds a value",
      snapshot([
        {
          name: "A_SECRET",
          scope: "agent",
          kind: "secret",
          version: 1,
          value: "v",
        },
      ]),
    ],
    ["what the purge leaves of an unreadable copy", UNREADABLE_ENV_START],
  ])("a copy this build cannot read gives none: %s", (_why, stored) => {
    expect(plainEnvOf(stored)).toBeUndefined();
  });
});
