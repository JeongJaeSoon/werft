import { describe, expect, test } from "bun:test";
import { claimedCatalogServer, mcpDenyOf } from "./mcp-settings.ts";

const start = (over: Record<string, unknown> = {}) => ({
  server: "docs",
  allowed_tools: ["mcp__docs__read"],
  credential_refs: ["docs-key"],
  revision: 1,
  ...over,
});

describe("claimedCatalogServer", () => {
  test("a session with a snapshot keeps the server it names, whatever its release names", () => {
    expect(
      claimedCatalogServer({ start: start(), releaseServer: "docs" }),
    ).toBe("docs");
    expect(
      claimedCatalogServer({ start: start(), releaseServer: "wiki" }),
    ).toBe("docs");
    expect(claimedCatalogServer({ start: start(), releaseServer: null })).toBe(
      "docs",
    );
  });

  test("a snapshot that names no server, or that this image cannot read, gives none", () => {
    expect(
      claimedCatalogServer({
        start: start({ server: null }),
        releaseServer: "docs",
      }),
    ).toBeNull();
    expect(
      claimedCatalogServer({ start: { server: 3 }, releaseServer: "docs" }),
    ).toBeNull();
  });

  test("a session without a snapshot follows its release, or has none", () => {
    expect(claimedCatalogServer({ start: null, releaseServer: "docs" })).toBe(
      "docs",
    );
    expect(
      claimedCatalogServer({ start: undefined, releaseServer: "docs" }),
    ).toBe("docs");
    expect(
      claimedCatalogServer({ start: null, releaseServer: null }),
    ).toBeNull();
  });
});

describe("mcpDenyOf", () => {
  test("reads the snapshot's string names, and nothing else", () => {
    expect(mcpDenyOf({ mcp_deny: ["mcp__docs__x", 3] })).toEqual([
      "mcp__docs__x",
    ]);
    expect(mcpDenyOf({})).toEqual([]);
    expect(mcpDenyOf(null)).toEqual([]);
    expect(mcpDenyOf({ mcp_deny: "mcp__docs__x" })).toEqual([]);
  });
});
