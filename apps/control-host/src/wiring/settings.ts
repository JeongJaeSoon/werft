import {
  ACCESS_CONTROL_SETTING_LISTS,
  type AnySettingDefinition,
  API_SETTING_LISTS,
  GITHUB_SETTING_LISTS,
  GITHUB_SETTINGS,
  INSTALLATION_CONFIG,
  MEMORY_SETTINGS,
  SIGN_IN_SETTINGS,
  SLACK_SETTING_LISTS,
  SLACK_SETTINGS,
  WORKSPACE_SETTINGS,
  WORKSPACE_VALUES,
} from "@werft-ai/contracts";
import {
  achievementJudgeSection,
  apiConnectionsSection,
  connectionsSection,
  credentialLifetimesSection,
  type Database,
  egressSection,
  githubCeilingSection,
  githubPackagesSection,
  installationConfigSection,
  mcpServersSection,
  memoryCeilingSection,
  repositoriesSection,
  workspaceSettingsSection,
} from "@werft-ai/db";
import { maskingRulesSection } from "@werft-ai/db/masking";
import type { SettingSection, TransferDefinitions } from "@werft-ai/platform";

/**
 * Every setting of a workspace and of the installation, whichever domain
 * defines it. Put together here because `settings` may import neither those
 * domains nor Slack's.
 */
export const SETTINGS: readonly AnySettingDefinition[] = [
  API_SETTING_LISTS,
  GITHUB_SETTING_LISTS,
  ACCESS_CONTROL_SETTING_LISTS,
  SLACK_SETTING_LISTS,
  WORKSPACE_SETTINGS,
  WORKSPACE_VALUES,
  MEMORY_SETTINGS,
  GITHUB_SETTINGS,
  SIGN_IN_SETTINGS,
  SLACK_SETTINGS,
  INSTALLATION_CONFIG,
].flatMap((group) => Object.values<AnySettingDefinition>(group));

/** What a settings file carries of them. */
export const TRANSFER_DEFINITIONS: TransferDefinitions = {
  lists: new Map(
    SETTINGS.flatMap((setting) =>
      setting.kind === "list" && setting.move.file
        ? [[setting.id, setting]]
        : [],
    ),
  ),
  values: new Map(
    SETTINGS.flatMap((setting) =>
      setting.kind === "value" && setting.move.file
        ? [[setting.id, setting]]
        : [],
    ),
  ),
};

/** How each owner reads and writes those: written in this order. */
export const SETTING_SECTIONS: readonly SettingSection<Database>[] = [
  connectionsSection,
  repositoriesSection,
  mcpServersSection,
  apiConnectionsSection,
  egressSection,
  maskingRulesSection,
  workspaceSettingsSection,
  achievementJudgeSection,
  memoryCeilingSection,
  githubCeilingSection,
  githubPackagesSection,
  credentialLifetimesSection,
  installationConfigSection,
];

const AUDIT_EXPORT: string = INSTALLATION_CONFIG.audit_export_enabled.id;

/**
 * The sections of an API without an object store: a file turns the audit
 * export on there no more than the console does.
 */
export const SECTIONS_WITHOUT_OBJECT_STORE = SETTING_SECTIONS.map((section) =>
  section === installationConfigSection
    ? {
        ...installationConfigSection,
        refused: async (tx: Database, values: ReadonlyMap<string, unknown>) =>
          new Map([
            ...((await installationConfigSection.refused?.(tx, values)) ?? []),
            ...(values.get(AUDIT_EXPORT) === true
              ? [[AUDIT_EXPORT, "object_store_disabled"] as const]
              : []),
          ]),
      }
    : section,
);
