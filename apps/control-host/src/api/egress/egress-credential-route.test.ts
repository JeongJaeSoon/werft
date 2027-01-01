import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db/schema";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  egressCredentialHosts,
  egressCredentialRoute,
  egressCredentialRoutesOf,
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

  test("[보안] every name of a public registry is routed on 443 and 80, and nothing else is on 80", async () => {
    const routed = await egressRoutedHosts(sources)("ws");
    const hostsOn80 = await egressCredentialHosts(sources)("ws", 80);
    const registries = [
      "api.rubygems.org",
      "bundler.rubygems.org",
      "cloudfront-index.crates.io",
      "cloudfront-static.crates.io",
      "fastly-index.crates.io",
      "fastly-static.crates.io",
      "files.pythonhosted.org",
      "index.crates.io",
      "index.rubygems.org",
      "maven-central-asia.storage-download.googleapis.com",
      "maven-central-asia.storage.googleapis.com",
      "maven-central-eu.storage-download.googleapis.com",
      "maven-central-eu.storage.googleapis.com",
      "maven-central.storage-download.googleapis.com",
      "maven-central.storage.googleapis.com",
      "proxy.golang.org",
      "pypi.org",
      "registry.npmjs.com",
      "registry.npmjs.org",
      "registry.yarnpkg.com",
      "repo.apache.maven.org",
      "repo.maven.apache.org",
      "repo1.maven.org",
      "rubygems.org",
      "static.crates.io",
      "sum.golang.google.cn",
      "sum.golang.org",
      "www.rubygems.org",
      "yarn.npmjs.org",
    ];
    for (const host of registries) {
      expect([host, routed(host, 443), routed(host, 80)]).toEqual([
        host,
        true,
        true,
      ]);
    }
    expect(hostsOn80.sort()).toEqual(registries);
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

test("a server imported and not yet connected carries no credential to its host", async () => {
  const client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Parameters<
    typeof egressCredentialRoutesOf
  >[0];
  const workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
    [workspaceId],
  );
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, network) VALUES ($1, $2, 'imported', 'https://imported.example.com/mcp', 'bearer', 'unchecked'), ($3, $2, 'checked', 'https://checked.example.com/mcp', 'bearer', 'public')",
    [randomUUID(), workspaceId, randomUUID()],
  );
  const routed = await egressCredentialRoutesOf(db, null).routed(workspaceId);
  expect(routed("checked.example.com", 443)).toBe(true);
  expect(routed("imported.example.com", 443)).toBe(false);
  await client.close();
}, 120_000);
