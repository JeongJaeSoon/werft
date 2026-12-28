import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { GOOGLE_DRIVE_MCP } from "@werft-ai/contracts";
import { startCredentialProxy } from "../apps/egress-proxy/src/credential.ts";
import {
  MCP_PATH,
  routeOf,
} from "../apps/egress-proxy/src/credential-route.ts";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";

const PARTS = Object.keys(GOOGLE_DRIVE_MCP.parts);
const servers: Array<{ stop(force?: boolean): unknown }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

describe("the other servers a registered MCP server stands for", () => {
  test("the egress proxy routes every part the API knows", () => {
    expect(PARTS.length).toBeGreaterThan(0);
    for (const part of PARTS) {
      const path = `/mcp/${GOOGLE_DRIVE_MCP.name}/${part}`;
      expect(routeOf("POST", path, "")).toEqual({
        purpose: "mcp",
        server: GOOGLE_DRIVE_MCP.name,
        part,
        path: "",
        search: "",
      });
    }
  });

  test("a part is no path of the authorizer's own listener, and takes no other method, query or segment", () => {
    for (const part of PARTS) {
      const path = `/mcp/${GOOGLE_DRIVE_MCP.name}/${part}`;
      expect(MCP_PATH.test(path)).toBe(false);
      expect(routeOf("PUT", path, "")).toBeNull();
      expect(routeOf("POST", path, "?x=1")).toBeNull();
      expect(routeOf("POST", `${path}/more`, "")).toBeNull();
      expect(routeOf("POST", `${path}/`, "")).toBeNull();
    }
  });

  test("the authorizer is asked about the part, with and without a call", async () => {
    const asked: Record<string, unknown>[] = [];
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        asked.push((await request.json()) as Record<string, unknown>);
        return new Response(null, { status: 403 });
      },
    });
    const proxy = startCredentialProxy({
      authorizer: {
        url: `http://127.0.0.1:${authorizer.port}/authorize`,
        token: randomBytes(24).toString("hex"),
      },
      hostname: "127.0.0.1",
      logger: createProxyLogger("info", () => {}),
      policy: { allow: [], allowPrivate: [] },
      port: 0,
    });
    servers.push(proxy, authorizer);
    const origin = `http://127.0.0.1:${proxy.port}/mcp/google-drive`;
    const headers = {
      authorization: `Bearer ${randomBytes(24).toString("hex")}`,
    };
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    await fetch(`${origin}/docs`, { method: "POST", headers, body });
    await fetch(`${origin}/sheets`, { headers });
    await fetch(origin, { method: "POST", headers, body });
    expect(asked.map(({ server, part }) => [server, part])).toEqual([
      ["google-drive", "docs"],
      ["google-drive", "sheets"],
      ["google-drive", undefined],
    ]);
  });
});
