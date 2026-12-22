import type { RuntimeConfig } from "@werft-ai/contracts";
import { repositoryInstructionsOn } from "@werft-ai/contracts";

// A worker that announced `repository_instructions` is handed the project
// settings switch by that name; any other gets `claude_md`, the only one it
// parses. The value is the same, so no fingerprint moves with the name.
export function withSettingsNamedFor(
  config: RuntimeConfig,
  neutral: boolean,
): RuntimeConfig {
  const settings = config.project_settings;
  if (!neutral || settings === undefined) return config;
  return {
    ...config,
    project_settings: {
      repository_instructions: repositoryInstructionsOn(settings),
    },
  };
}

export function withRestoreSettingsNamedFor(
  restore: { restore_runtime_configs?: RuntimeConfig[] },
  neutral: boolean,
): { restore_runtime_configs?: RuntimeConfig[] } {
  return restore.restore_runtime_configs === undefined
    ? restore
    : {
        restore_runtime_configs: restore.restore_runtime_configs.map((config) =>
          withSettingsNamedFor(config, neutral),
        ),
      };
}
