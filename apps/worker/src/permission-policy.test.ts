import { describe, expect, test } from "bun:test";
import type { RuntimeConfig } from "@werft-ai/contracts";
import { permissionPolicyDigest } from "./permission-policy.ts";

const BINDING = `sha256:${"c".repeat(64)}`;

const BASE: RuntimeConfig = {
  model: "fake-model",
  tools: ["Bash", "Read"],
  disallowed_tools: ["WebFetch", "Write"],
  permission_mode: "auto",
  provider: {
    kind: "anthropic",
    endpoint: "http://127.0.0.1:4000",
    auth: { kind: "egress_token", token: "fake-provider" },
  },
  mcp_servers: [
    {
      name: "github",
      endpoint: "https://api.example.com/mcp",
      binding: BINDING,
      access: { kind: "egress_token", token: "fake-a" },
      platform: true,
      trusted: ["push", "pull_request"],
    },
    {
      name: "docs",
      endpoint: "https://docs.example.com/mcp",
      binding: BINDING,
      access: { kind: "egress_token", token: "fake-b" },
    },
  ],
};

describe("permissionPolicyDigest", () => {
  test("is the same for the same rules in another order, with other tokens, model or provider", () => {
    const [github, docs] = BASE.mcp_servers ?? [];
    if (github === undefined || docs === undefined) throw new Error("fixture");
    const same: RuntimeConfig = {
      ...BASE,
      model: "another-model",
      tools: ["Read", "Bash"],
      disallowed_tools: ["Write", "WebFetch"],
      provider: {
        kind: "anthropic",
        endpoint: "http://127.0.0.1:4001",
        auth: { kind: "egress_token", token: "fake-provider-2" },
      },
      mcp_servers: [
        { ...docs, access: { kind: "egress_token", token: "fake-b-2" } },
        { ...github, trusted: ["pull_request", "push"] },
      ],
    };
    expect(permissionPolicyDigest(same)).toBe(permissionPolicyDigest(BASE));
    expect(permissionPolicyDigest(BASE)).toMatch(/^[0-9a-f]{64}$/);
  });

  test("changes with the mode, a tool, a denied tool, the engine settings or a server", () => {
    const base = permissionPolicyDigest(BASE);
    const [github, docs] = BASE.mcp_servers ?? [];
    if (github === undefined || docs === undefined) throw new Error("fixture");
    for (const changed of [
      { ...BASE, permission_mode: "default" },
      { ...BASE, tools: ["Bash"] },
      { ...BASE, disallowed_tools: ["Write"] },
      { ...BASE, builtin_tools: { ask: ["Write"], block: [] } },
      { ...BASE, builtin_tools: { ask: [], block: ["Write"] } },
      { ...BASE, engine_settings: { permissions: { deny: ["Bash(rm:*)"] } } },
      { ...BASE, mcp_servers: [github] },
      {
        ...BASE,
        mcp_servers: [
          github,
          { ...docs, endpoint: "https://other.example/mcp" },
        ],
      },
      { ...BASE, mcp_servers: [{ ...github, trusted: ["push"] }, docs] },
      { ...BASE, mcp_servers: [github, { ...docs, platform: true as const }] },
    ] as RuntimeConfig[]) {
      expect(permissionPolicyDigest(changed)).not.toBe(base);
    }
  });
});
