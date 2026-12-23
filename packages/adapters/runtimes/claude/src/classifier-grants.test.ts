import { describe, expect, test } from "bun:test";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { CARRIED, ClassifierGrants } from "./classifier-grants.ts";

describe("a grant handed to a call", () => {
  function reserved() {
    const grants = new ClassifierGrants();
    const allowed = grants.keyOf("Bash", { command: "ls" }, undefined);
    const changed = grants.keyOf("Bash", { command: "ls -a" }, undefined);
    if (allowed === null || changed === null) throw new Error("no key");
    const approval = { localId: "local", inputHash: "a".repeat(64) };
    grants.allow(allowed, approval);
    expect(grants.reserve(allowed, "toolu_1")).toBe(true);
    return { grants, allowed, changed, approval };
  }

  test("is spent by that call with the arguments it was allowed for", () => {
    const { grants, allowed, approval } = reserved();
    expect(grants.take("toolu_1", allowed)).toEqual(approval);
  });

  test("is dropped, unspent, when the call's arguments are no longer those", () => {
    const { grants, allowed, changed } = reserved();
    expect(grants.take("toolu_1", changed)).toBeUndefined();
    expect(grants.take("toolu_1", allowed)).toBeUndefined();
  });
});

describe("an allow carried from a parked turn", () => {
  const INPUT = { command: "ls" };

  function carried() {
    const grants = new ClassifierGrants();
    grants.carry({ refusedCallAllows: [approvalInputHash("Bash", INPUT)] });
    const key = grants.keyOf("Bash", INPUT, undefined);
    if (key === null) throw new Error("no key");
    return { grants, key };
  }

  test("is handed to the main thread's next call with those arguments, once, and is the host's to answer", () => {
    const { grants, key } = carried();
    expect(grants.reserve(key, "toolu_1")).toBe(true);
    expect(grants.reserve(key, "toolu_2")).toBe(false);
    expect(grants.take("toolu_1", key)).toBe(CARRIED);
    expect(grants.reserve(key, "toolu_3")).toBe(false);
  });

  test("is not handed to a call with other arguments, another tool's, or a subagent's", () => {
    const { grants } = carried();
    for (const other of [
      grants.keyOf("Bash", { command: "ls -a" }, undefined),
      grants.keyOf("Read", INPUT, undefined),
      grants.keyOf("Bash", INPUT, "agent-1"),
    ]) {
      if (other === null) throw new Error("no key");
      expect(grants.reserve(other, "toolu_1")).toBe(false);
    }
  });

  test("ends with its turn, spent or not", () => {
    const { grants, key } = carried();
    grants.turnEnded({ unprompted: false });
    expect(grants.reserve(key, "toolu_1")).toBe(false);
  });

  test("a carried refusal is of the main thread's same call, not of other arguments, another tool's or a subagent's", () => {
    const grants = new ClassifierGrants();
    grants.carry({ refusedCalls: [approvalInputHash("Bash", INPUT)] });
    expect(
      [
        grants.keyOf("Bash", INPUT, undefined),
        grants.keyOf("Bash", { command: "ls -a" }, undefined),
        grants.keyOf("Read", INPUT, undefined),
        grants.keyOf("Bash", INPUT, "agent-1"),
      ].map((key) => key !== null && grants.wasRefused(key)),
    ).toEqual([true, false, false, false]);
  });
});
