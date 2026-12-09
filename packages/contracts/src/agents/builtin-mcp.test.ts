import { describe, expect, test } from "bun:test";
import { WORKSPACE_MCP_RESERVED_NAMES } from "../api/workspace-mcp.ts";
import {
  BUILTIN_MCP_SERVER_NAMES,
  MCP_RESERVED_SERVER_NAMES,
} from "./builtin-mcp.ts";

describe("the built-in MCP server names", () => {
  test("the built-in and reserved name lists keep their values and order", () => {
    expect([...BUILTIN_MCP_SERVER_NAMES]).toEqual(["github", "werft"]);
    // The database check is written from this list: a new value or order
    // is a migration.
    expect([...MCP_RESERVED_SERVER_NAMES]).toEqual(["github", "browser"]);
    expect([...WORKSPACE_MCP_RESERVED_NAMES]).toEqual([
      "github",
      "browser",
      "memory",
      "werft",
    ]);
  });

  test("no workspace server registers under a built-in server's name", () => {
    for (const name of BUILTIN_MCP_SERVER_NAMES) {
      expect(WORKSPACE_MCP_RESERVED_NAMES).toContain(name);
    }
  });
});
