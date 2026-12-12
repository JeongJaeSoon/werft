import { describe, expect, test } from "bun:test";
import { EGRESS_PURPOSE_VALUES } from "@werft-ai/contracts";
import { LINE_HOLD_MS } from "../apps/egress-proxy/src/provider-line-hold.ts";
import { EGRESS_PURPOSES } from "../apps/egress-proxy/src/purposes.ts";
import { RELAY_REQUEST_WAIT_MS } from "../packages/adapters/runtimes/claude/src/remote-mcp.ts";

describe("egress purposes", () => {
  test("an attempt's egress token purposes keep their values and order", () => {
    // The worker_credentials check is written from this list: a new value
    // or order is a migration.
    expect([...EGRESS_PURPOSE_VALUES]).toEqual([
      "provider",
      "repository",
      "object_store",
      "mcp",
      "packages",
    ]);
  });

  test("the egress proxy's purposes are the platform's and the judge's own", () => {
    expect([...EGRESS_PURPOSES]).toEqual([
      ...EGRESS_PURPOSE_VALUES,
      "judgment",
    ]);
  });

  test("an MCP relay request waits past the longest the proxy holds an exchange for its turn, and the SDK's 60 s on top", () => {
    expect(Math.max(...Object.values(LINE_HOLD_MS))).toBe(240_000);
    expect(RELAY_REQUEST_WAIT_MS).toBe(300_000);
  });
});
