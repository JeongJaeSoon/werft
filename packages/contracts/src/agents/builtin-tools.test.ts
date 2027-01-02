import { describe, expect, test } from "bun:test";
import {
  builtinToolPermissionsOf,
  builtinToolsThat,
  putBuiltinToolPermissionsRequestSchema,
} from "./builtin-tools.ts";

describe("an agent's built-in tools", () => {
  test("a group nothing is kept of is allowed", () => {
    expect(builtinToolPermissionsOf({ web: "ask" })).toEqual({
      shell: "allow",
      file_edit: "allow",
      web: "ask",
    });
  });

  test("[보안] what does not read allows nothing", () => {
    for (const stored of [{ shell: "on" }, { other: "ask" }, [], "x", 1]) {
      expect(
        builtinToolsThat("block", builtinToolPermissionsOf(stored)),
      ).toEqual([
        "Bash",
        "Edit",
        "Write",
        "NotebookEdit",
        "WebFetch",
        "WebSearch",
      ]);
    }
  });

  test("a save names at least one group, each with what it was read as", () => {
    const takes = (permissions: object, expected_permissions: object) =>
      putBuiltinToolPermissionsRequestSchema.safeParse({
        permissions,
        expected_permissions,
      }).success;
    expect(takes({ web: "ask" }, { web: "allow" })).toBe(true);
    expect(takes({}, {})).toBe(false);
    expect(takes({ web: "ask" }, {})).toBe(false);
    expect(takes({ web: "ask" }, { web: "allow", shell: "allow" })).toBe(false);
    expect(takes({ Read: "ask" }, { Read: "allow" })).toBe(false);
  });
});
