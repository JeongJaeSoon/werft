import { describe, expect, test } from "bun:test";
import { workspaceRestoreOnWire } from "./context-restart.ts";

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
