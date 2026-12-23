import { describe, expect, test } from "bun:test";
import {
  egressCredentialRoute,
  egressModelEndpoint,
  egressRoutedHosts,
} from "./egress-credential-route.ts";

const sources = {
  objectStoreUrl: "https://objects.example.com",
  connectionEndpoints: async () => ["https://llm.example.com"],
  repositoryUrls: async () => ["https://github.com/acme/app.git"],
  mcpServerUrls: async () => ["https://mcp.example.com/v1/mcp"],
};

describe("the credential routes", () => {
  test("[보안] a registry, GitHub Packages, the object store and a workspace's own credential hosts are routed, at their port only", async () => {
    const route = egressCredentialRoute(sources);
    const routed = await egressRoutedHosts(sources)("ws");
    for (const host of [
      "registry.npmjs.org",
      "pypi.org",
      "files.pythonhosted.org",
      "npm.pkg.github.com",
      "rubygems.pkg.github.com",
      "objects.example.com",
      "llm.example.com",
      "github.com",
      "mcp.example.com",
    ]) {
      expect([host, await route("ws", host, 443), routed(host, 443)]).toEqual([
        host,
        true,
        true,
      ]);
    }
    expect(routed("registry.npmjs.org", 8443)).toBe(false);
  });

  test("[보안] only a model connection's endpoint that no other route holds is a model endpoint", async () => {
    const model = egressModelEndpoint(sources);
    expect(await model("ws", "llm.example.com", 443)).toBe(true);
    for (const [host, port] of [
      ["llm.example.com", 8443],
      ["github.com", 443],
      ["mcp.example.com", 443],
      ["registry.npmjs.org", 443],
    ] as const) {
      expect([host, port, await model("ws", host, port)]).toEqual([
        host,
        port,
        false,
      ]);
    }
    const shared = egressModelEndpoint({
      ...sources,
      connectionEndpoints: async () => [
        "https://mcp.example.com",
        "https://registry.npmjs.org",
      ],
    });
    expect(await shared("ws", "mcp.example.com", 443)).toBe(false);
    expect(await shared("ws", "registry.npmjs.org", 443)).toBe(false);
  });

  test("[보안] another path's hold on a model endpoint is that of the workspace asked about", async () => {
    const model = egressModelEndpoint({
      ...sources,
      connectionEndpoints: async () => ["https://mcp.example.com"],
      mcpServerUrls: async (workspaceId) =>
        workspaceId === "ws" ? ["https://mcp.example.com/v1/mcp"] : [],
    });
    expect(await model("ws", "mcp.example.com", 443)).toBe(false);
    expect(await model("other", "mcp.example.com", 443)).toBe(true);
  });
});
