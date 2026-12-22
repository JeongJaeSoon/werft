import { describe, expect, test } from "bun:test";
import {
  egressCredentialRoute,
  egressRoutedHost,
} from "./egress-credential-route.ts";

const sources = {
  objectStoreUrl: "https://objects.example.com",
  connectionEndpoints: async () => ["https://llm.example.com"],
  repositoryUrls: async () => ["https://github.com/acme/app.git"],
  mcpServerUrls: async () => ["https://mcp.example.com/v1/mcp"],
};

describe("the credential routes every workspace has", () => {
  test("[보안] a public registry, GitHub Packages and the object store stay credential routes the forward port refuses, saved rows or not", async () => {
    const route = egressCredentialRoute(sources);
    const routed = egressRoutedHost(sources.objectStoreUrl);
    for (const host of [
      "registry.npmjs.org",
      "pypi.org",
      "files.pythonhosted.org",
      "npm.pkg.github.com",
      "rubygems.pkg.github.com",
      "objects.example.com",
    ]) {
      expect([host, await route("ws", host, 443), routed(host, 443)]).toEqual([
        host,
        true,
        true,
      ]);
    }
  });

  test("[보안] a workspace's own credential hosts and other ports are not told open already", async () => {
    const route = egressCredentialRoute(sources);
    const routed = egressRoutedHost(sources.objectStoreUrl);
    for (const host of ["llm.example.com", "github.com", "mcp.example.com"]) {
      expect([host, await route("ws", host, 443), routed(host, 443)]).toEqual([
        host,
        true,
        false,
      ]);
    }
    expect(routed("registry.npmjs.org", 8443)).toBe(false);
    expect(egressRoutedHost(null)("objects.example.com", 443)).toBe(false);
  });
});
