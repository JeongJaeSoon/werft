import { createHash } from "node:crypto";
import { canonicalJson, type RuntimeConfig } from "@werft-ai/contracts";

const sorted = (values: readonly string[] | undefined) =>
  [...(values ?? [])].sort();

/**
 * What decides whether the engine may run a call, from a claim's config:
 * the mode, the tools and the rules it starts with, and the MCP servers it
 * reaches. A grant a person gave under one policy is not spent under
 * another. The servers' tokens are left out: a new one changes no rule.
 */
export function permissionPolicyDigest(config: RuntimeConfig): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        permission_mode: config.permission_mode,
        tools: sorted(config.tools),
        disallowed_tools: sorted(config.disallowed_tools),
        // Left out where nothing is set, as a worker before it reads it.
        ...(config.builtin_tools === undefined
          ? {}
          : {
              builtin_tools: {
                ask: sorted(config.builtin_tools.ask),
                block: sorted(config.builtin_tools.block),
              },
            }),
        engine_settings: config.engine_settings ?? null,
        mcp_servers: (config.mcp_servers ?? [])
          .map((server) => ({
            name: server.name,
            endpoint: server.endpoint,
            binding: server.binding,
            platform: server.platform === true,
            trusted: sorted(server.trusted),
          }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      }),
    )
    .digest("hex");
}
