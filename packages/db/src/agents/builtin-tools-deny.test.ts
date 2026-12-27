import { describe, expect, test } from "bun:test";
import {
  builtinToolsDenyOf,
  pinnedLimitOf,
} from "../access-control/agent-caller-limits.ts";

const pinned = (tools_deny: unknown) => ({
  v: 1,
  tools_deny,
  repositories: null,
  mcp_servers: null,
  credentials_deny: [],
  revision: 1,
});

test("a pinned limit is read whatever it says of the retired credentials_deny", () => {
  const { credentials_deny: _, ...without } = pinned(["Bash"]);
  const filled = { ...without, credentials_deny: ["notion"] };
  for (const limit of [without, filled]) {
    expect(pinnedLimitOf(limit)?.tools_deny).toEqual(["Bash"]);
  }
  expect(pinnedLimitOf({ ...without, tools_deny: "Bash" })).toBeNull();
});

describe("builtinToolsDenyOf", () => {
  test("a session with no pinned limit denies nothing", () => {
    expect(builtinToolsDenyOf(null)).toEqual([]);
    expect(builtinToolsDenyOf(undefined)).toEqual([]);
    expect(builtinToolsDenyOf(pinned([]))).toEqual([]);
  });

  test("built-in names pass and mcp__ names are left to the MCP paths", () => {
    expect(
      builtinToolsDenyOf(pinned(["Bash", "mcp__github__push", "WebFetch"])),
    ).toEqual(["Bash", "WebFetch"]);
  });

  test("a limit this image cannot read fails instead of lifting the denial", () => {
    for (const unreadable of [
      pinned(["Bash", 7]),
      pinned("Bash"),
      { ...pinned(["Bash"]), v: 2 },
      {},
      "Bash",
    ]) {
      expect(() => builtinToolsDenyOf(unreadable)).toThrow();
    }
    // Damage elsewhere in the row does not hide the tools it denies.
    expect(
      builtinToolsDenyOf({ ...pinned(["Bash"]), credentials_deny: null }),
    ).toEqual(["Bash"]);
  });
});
