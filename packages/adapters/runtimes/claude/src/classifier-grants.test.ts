import { describe, expect, test } from "bun:test";
import { ClassifierGrants } from "./classifier-grants.ts";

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
