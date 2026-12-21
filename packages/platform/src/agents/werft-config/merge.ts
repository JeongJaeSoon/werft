import type { WerftConfig, WerftConfigCommand } from "@werft-ai/contracts";
import { type SkippedEnv, usableEnv } from "./env.ts";

/** A repository's config. The caller orders the list: the session's own repository first, then in the order attached. */
export interface RepositoryConfig {
  readonly repositoryId: string;
  readonly config: WerftConfig;
}

/** A tool two repositories want at different versions. The earlier one is kept. */
export interface ToolConflict {
  readonly tool: string;
  readonly kept: { readonly repositoryId: string; readonly version: string };
  readonly lost: { readonly repositoryId: string; readonly version: string };
}

export interface MergedWerftConfig {
  readonly tools: Readonly<Record<string, string>>;
  readonly conflicts: readonly ToolConflict[];
  /** On when any repository turns it on; `repositoryIds` are the ones that did. */
  readonly docker: {
    readonly enabled: boolean;
    readonly repositoryIds: readonly string[];
  };
  readonly env: Readonly<Record<string, string>>;
  /**
   * Per repository, the values it set that differ from the one in `env`. They
   * are told to the agent as text, for that repository's commands only.
   */
  readonly envOverrides: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly skippedEnv: readonly (SkippedEnv & {
    readonly repositoryId: string;
  })[];
  /** Not merged: each repository's commands as they are. */
  readonly commands: readonly {
    readonly repositoryId: string;
    readonly setup: readonly WerftConfigCommand[];
    readonly start: readonly WerftConfigCommand[];
  }[];
}

/**
 * Merges the configs of a session's repositories. Where they disagree the
 * earlier repository wins, so attaching one more never changes a version or a
 * value already in use. Each repository's `env` is filtered first: a line one
 * repository may not set does not hide a usable line of a later one.
 */
export function mergeWerftConfigs(
  list: readonly RepositoryConfig[],
  options: { readonly connectionNames: ReadonlySet<string> },
): MergedWerftConfig {
  const tools = new Map<string, { repositoryId: string; version: string }>();
  const conflicts: ToolConflict[] = [];
  const dockerIds: string[] = [];
  const env = new Map<string, string>();
  const overrides = new Map<string, Record<string, string>>();
  const skippedEnv: MergedWerftConfig["skippedEnv"][number][] = [];
  for (const { repositoryId, config } of list) {
    for (const [tool, version] of Object.entries(config.tools)) {
      const kept = tools.get(tool);
      if (kept === undefined) tools.set(tool, { repositoryId, version });
      else if (kept.version !== version) {
        conflicts.push({ tool, kept, lost: { repositoryId, version } });
      }
    }
    if (config.docker) dockerIds.push(repositoryId);
    const usable = usableEnv(config.env, options);
    for (const skipped of usable.skipped) {
      skippedEnv.push({ repositoryId, ...skipped });
    }
    for (const [name, value] of Object.entries(usable.env)) {
      const kept = env.get(name);
      if (kept === undefined) env.set(name, value);
      else if (kept !== value) {
        overrides.set(repositoryId, {
          ...overrides.get(repositoryId),
          [name]: value,
        });
      }
    }
  }
  return {
    tools: Object.fromEntries(
      [...tools].map(([tool, { version }]) => [tool, version]),
    ),
    conflicts,
    docker: { enabled: dockerIds.length > 0, repositoryIds: dockerIds },
    env: Object.fromEntries(env),
    envOverrides: Object.fromEntries(overrides),
    skippedEnv,
    commands: list.map(({ repositoryId, config }) => ({
      repositoryId,
      setup: config.setup,
      start: config.start,
    })),
  };
}
