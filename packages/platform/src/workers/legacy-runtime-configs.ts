import {
  canonicalJsonOfJson,
  GITHUB_MCP_SERVER,
  MAX_RESTORE_CONFIGS,
  MCP_TOOL_PREFIX,
  type RuntimeConfig,
  runtimeConfigSchema,
} from "@werft-ai/contracts";
import { runtimeConfigWithMcp } from "../catalog/index.ts";
import {
  type AttachedSkill,
  attachedMcpServers,
  attachedSkills,
} from "../extensions/index.ts";
import {
  builtinMcpServers,
  type McpClaimSession,
  sessionAttachmentsOf,
} from "./mcp-egress/builtin-mcp-servers.ts";

/**
 * Stands in for the egress token in a stored config. The digest leaves the
 * credential out, and a claim puts its own token back (`servedLegacyConfig`),
 * so a table never holds one that could be replayed.
 */
export const LEGACY_CONFIG_TOKEN = "legacy-config-carries-no-credential";

/**
 * What a session keeps in `sessions.legacy_runtime_configs` once it is pinned
 * to another config: `earlier` first, then what it held, without repeats and
 * to the cap a claim offers.
 */
export function withEarlierConfig(
  stored: unknown,
  earlier: RuntimeConfig,
): RuntimeConfig[] {
  return dedupe([
    storableLegacyConfig(earlier),
    ...legacyConfigsFromRow(stored),
  ]).slice(0, MAX_RESTORE_CONFIGS);
}

/**
 * A config as `sessions.legacy_runtime_configs` holds it: one a session ran
 * before it was pinned to another, kept so a checkpoint made under it
 * restores. Without the credentials and rules a claim sets itself, none
 * of which a digest reads; its MCP servers stay, as `storedMcp` keeps them,
 * and so do its skills, which a digest reads by name and version.
 */
export function storableLegacyConfig(config: RuntimeConfig): RuntimeConfig {
  const {
    disallowed_tools: _denied,
    builtin_tools: _builtin,
    // Re-merged at every claim from the rules saved then, like the denies.
    engine_settings: _settings,
    mcp_servers: _mcp,
    ...kept
  } = config;
  return {
    ...kept,
    ...storedMcp(config),
    provider: {
      ...config.provider,
      auth: { kind: "egress_token", token: LEGACY_CONFIG_TOKEN },
    },
  };
}

/**
 * The servers of a config as a row keeps them: the name, address and binding
 * a checkpoint's fingerprint was made over, under a stand-in token. A
 * server's binding names the release, so a config kept from another release
 * restores only with the servers it ran with. The marks a claim sets for the
 * worker it answers (`platform`, `trusted`) are in no fingerprint and not kept.
 */
function storedMcp(config: RuntimeConfig): Pick<RuntimeConfig, "mcp_servers"> {
  if (config.mcp_servers === undefined) return {};
  return {
    mcp_servers: config.mcp_servers.map(({ name, endpoint, binding }) => ({
      name,
      endpoint,
      binding,
      access: { kind: "egress_token", token: LEGACY_CONFIG_TOKEN },
    })),
  };
}

/**
 * The config a claim of the session runs, with what that claim attaches and
 * a checkpoint's fingerprint reads: its skills, its workspace servers and the
 * built-in `github`, on the release the session holds. What a session keeps
 * of itself when it is pinned to another release, or hands a session that
 * restores its checkpoints.
 */
export function ranConfigWithAttachments(
  ran: RuntimeConfig,
  session: Pick<McpClaimSession, "workspaceMcp" | "githubMcp" | "extensions">,
): RuntimeConfig {
  const attached = sessionAttachmentsOf(builtinMcpServers({}), session, {
    trust: false,
    werft: false,
  });
  const withMcp = runtimeConfigWithMcp(
    ran,
    attachedMcpServers(attached, "claimed"),
    LEGACY_CONFIG_TOKEN,
  );
  return withExtensions(withMcp, claimedExtensionsOf(attachedSkills(attached)));
}

/** The skills a session pinned, as a claim's config names them. */
export function claimedExtensionsOf(
  pinned: readonly AttachedSkill[],
): RuntimeConfig["extensions"] {
  return pinned.length === 0
    ? undefined
    : pinned.map(({ name, digest, scope, pluginName }) => ({
        name,
        digest,
        scope,
        ...(pluginName === undefined ? {} : { plugin_name: pluginName }),
      }));
}

export function withExtensions(
  config: RuntimeConfig,
  extensions: RuntimeConfig["extensions"],
): RuntimeConfig {
  return extensions === undefined ? config : { ...config, extensions };
}

/**
 * The configs a claim offers to restore under, each with its skills. One
 * kept with its own keeps them. One without ran with the session's skills
 * now, which is every config but those its row keeps; and when the row keeps
 * one without, that one ran with none, or was kept before a session's skills
 * could move, when they were the session's now: nothing tells which, so the
 * configs without are offered both ways, the second filling what the cap
 * leaves.
 */
export function withRestoreExtensions(
  restore: { restore_runtime_configs?: RuntimeConfig[] },
  extensions: RuntimeConfig["extensions"],
  stored: unknown,
): { restore_runtime_configs?: RuntimeConfig[] } {
  const configs = restore.restore_runtime_configs;
  if (configs === undefined) return restore;
  const bare = configs.filter((config) => config.extensions === undefined);
  const filled = configs.map((config) =>
    config.extensions === undefined
      ? withExtensions(config, extensions)
      : config,
  );
  const keptBare = legacyConfigsFromRow(stored).some(
    (config) => config.extensions === undefined,
  );
  return {
    restore_runtime_configs: keptBare
      ? appendNew(filled, bare).slice(0, MAX_RESTORE_CONFIGS)
      : filled,
  };
}

/**
 * Every skill a config the session's row keeps names: a claim hands them to
 * its worker with that config, so the worker's claim schema has to take them.
 */
export function legacyExtensions(
  stored: unknown,
): NonNullable<RuntimeConfig["extensions"]> {
  return legacyConfigsFromRow(stored).flatMap(
    (config) => config.extensions ?? [],
  );
}

/**
 * The column read back; an entry that no longer parses is left out. Of a
 * server a row holds, a claim hands on only what `storedMcp` keeps: never a
 * token or a mark, and the worker runs none of them (a restore config is
 * only matched against a checkpoint).
 */
export function legacyConfigsFromRow(value: unknown): RuntimeConfig[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry) => {
      const parsed = runtimeConfigSchema.safeParse(entry);
      if (!parsed.success) return [];
      const { mcp_servers: _mcp, ...kept } = parsed.data;
      return [{ ...kept, ...storedMcp(parsed.data) }];
    })
    .slice(0, MAX_RESTORE_CONFIGS);
}

/** A stored config as a claim offers it: under this claim's own tokens. */
export function servedLegacyConfig(
  config: RuntimeConfig,
  providerToken: string,
  mcpToken: string,
): RuntimeConfig {
  return {
    ...config,
    ...(config.mcp_servers === undefined
      ? {}
      : {
          mcp_servers: config.mcp_servers.map((server) => ({
            ...server,
            access: { kind: "egress_token" as const, token: mcpToken },
          })),
        }),
    provider: {
      ...config.provider,
      auth: { kind: "egress_token", token: providerToken },
    },
  };
}

/**
 * A kept config with another list of the built-in `github` server's tools:
 * one kept without that server stays as it is.
 */
export function withGitHubTools(
  config: RuntimeConfig,
  tools: readonly string[],
): RuntimeConfig {
  if (!config.mcp_servers?.some(({ name }) => name === GITHUB_MCP_SERVER)) {
    return config;
  }
  const prefix = `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__`;
  return {
    ...config,
    tools: [
      ...config.tools.filter((tool) => !tool.startsWith(prefix)),
      ...tools,
    ],
  };
}

/** The configs a session's row keeps, each as a claim offers it. */
export function servedLegacyConfigs(
  binding: { legacyRuntimeConfigs?: unknown },
  providerToken: string,
  mcpToken: string,
): RuntimeConfig[] {
  return legacyConfigsFromRow(binding.legacyRuntimeConfigs).map((config) =>
    servedLegacyConfig(config, providerToken, mcpToken),
  );
}

/**
 * The longest list of workspace servers a claim of the session hands its
 * worker in one config: the ones it holds `now`, or those of a config its row
 * keeps, which is offered with the servers it ran with on another release.
 * The built-in `github` is not a workspace server.
 */
export function mostWorkspaceServers(
  now: readonly unknown[],
  stored: unknown,
): readonly unknown[] {
  return legacyConfigsFromRow(stored)
    .map((config) =>
      (config.mcp_servers ?? []).filter(
        (server) => server.name !== GITHUB_MCP_SERVER,
      ),
    )
    .reduce<readonly unknown[]>(
      (most, kept) => (kept.length > most.length ? kept : most),
      now,
    );
}

/**
 * `base` as it is, then the `extra` entries it does not already hold. `base`
 * keeps its repeats: the claim lists a config once per tool list it may run.
 */
export function appendNew(
  base: readonly RuntimeConfig[],
  extra: readonly RuntimeConfig[],
): RuntimeConfig[] {
  const held = new Set(base.map((config) => canonicalJsonOfJson(config)));
  return [
    ...base,
    ...dedupe([...extra]).filter(
      (config) => !held.has(canonicalJsonOfJson(config)),
    ),
  ];
}

export function dedupe(configs: RuntimeConfig[]): RuntimeConfig[] {
  const seen = new Set<string>();
  return configs.filter((config) => {
    const key = canonicalJsonOfJson(config);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
