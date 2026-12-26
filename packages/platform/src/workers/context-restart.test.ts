import { describe, expect, test } from "bun:test";
import { restorePlanResponseSchema } from "@werft-ai/contracts";
import { workspaceRestoreOnWire } from "./context-restart.ts";
import { restorePlanOnWire } from "./restore-plan-wire.ts";

const reuse = { nonce: "n", fingerprint: "f".repeat(64) };
const onWire = (held: string[], handed: string[]) =>
  workspaceRestoreOnWire(
    { workspaceReuse: { ...reuse, heldRepositoryIds: held } },
    handed.map((id) => ({ id })),
  ).workspace_reuse;

test("a claim says its volume is stale only where it is", () => {
  expect(workspaceRestoreOnWire({ workspaceStale: true }, [])).toEqual({
    workspace_stale: true,
  });
  expect(workspaceRestoreOnWire({}, [])).toEqual({});
});

test("a claim says the checkpoint it leaves out is damaged", () => {
  expect(
    workspaceRestoreOnWire(
      { workspaceStale: true, workspaceDamaged: true },
      [],
    ),
  ).toEqual({ workspace_stale: true, workspace_damaged: true });
});

test("a restore plan refused as damaged says so on the wire", () => {
  const refused = {
    status: "unavailable",
    code: "CHECKPOINT_UNAVAILABLE",
    reason: "the bundle is gone",
  } as const;
  for (const result of [refused, { ...refused, damaged: true as const }]) {
    const wire = restorePlanOnWire(result);
    expect(wire).toEqual(result);
    expect(restorePlanResponseSchema.parse(wire)).toEqual(result);
  }
});

describe("a claim's workspace_reuse and its repositories", () => {
  test.each([
    ["all of them", ["a", "b"], ["b", "a"]],
    ["one more than before", ["a"], ["a", "b"]],
    ["none, ever", [], []],
  ])("is handed to a claim with %s", (_, held, handed) => {
    expect(onWire(held, handed)).toEqual(reuse);
  });

  test.each([
    ["one missing", ["a", "b"], ["a"]],
    ["none of them", ["a"], []],
    ["another in its place", ["a"], ["b"]],
  ])("is withheld from a claim with %s", (_, held, handed) => {
    expect(onWire(held, handed)).toBeUndefined();
  });
});
