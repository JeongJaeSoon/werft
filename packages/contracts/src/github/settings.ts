import { z } from "zod";
import {
  type RepositoryCeiling,
  repositoryCeilingSchema,
} from "../api/repository-ceiling.ts";
import {
  defineSettingLists,
  defineSettings,
} from "../shared/setting-definition.ts";
import {
  GITHUB_CEILING_DEFAULT,
  type GitHubCeiling,
  storedGitHubCeilingSchema,
} from "./github-settings.ts";

const workspace = { scope: "workspace", change: "workspace.manage" } as const;

export const GITHUB_SETTINGS = defineSettings({
  github_ceiling: {
    ...workspace,
    schema: storedGitHubCeilingSchema,
    default: GITHUB_CEILING_DEFAULT,
    applies: "next_call",
    receipt: "set_github_ceiling",
    store: { table: "github_workspace_settings", columns: ["ceiling"] },
    move: { file: true },
    widens: (ceiling: GitHubCeiling) =>
      Object.entries(ceiling).some(
        ([feature, on]) =>
          on && !GITHUB_CEILING_DEFAULT[feature as keyof GitHubCeiling],
      ),
  },
  github_repository_ceiling: {
    ...workspace,
    schema: repositoryCeilingSchema.nullable(),
    default: null,
    applies: "next_call",
    receipt: "set_github_ceiling",
    store: {
      table: "github_workspace_settings",
      columns: ["repository_ceiling"],
    },
    refs: {
      list: "repositories",
      of: (ceiling: RepositoryCeiling | null) => ceiling?.repository_ids ?? [],
    },
    move: { file: true },
    // Null reaches none, so any value opens some.
    widens: (ceiling: unknown) => ceiling !== null,
  },
  github_oauth_client_secret: {
    ...workspace,
    schema: z.boolean(),
    default: false,
    applies: "now",
    receipt: "set_github_app",
    store: {
      table: "github_workspace_settings",
      columns: ["oauth_client_secret_set"],
    },
    move: { file: false, why: "secret" },
  },
  github_user_link_app: {
    ...workspace,
    schema: z.uuid().nullable(),
    default: null,
    applies: "now",
    receipt: "set_github_app",
    store: {
      table: "github_workspace_settings",
      columns: ["user_link_connection_id"],
    },
    move: { file: false, why: "this_installation" },
  },
  github_webhook_address: {
    schema: z.string().nullable(),
    default: null,
    scope: "installation",
    change: "installation.settings.manage",
    applies: "now",
    receipt: "update_github_webhook_settings",
    store: { table: "github_webhook_settings", columns: ["public_url"] },
    move: { file: false, why: "this_installation" },
  },
});

export const GITHUB_SETTING_LISTS = defineSettingLists({
  repositories: {
    table: "catalog_repositories",
    identity: "id",
    scope: "installation",
    change: "workspace.manage",
    applies: "now",
    receipt: "import_repository",
    move: { file: true, needs: "private_key" },
  },
  repository_github_apps: {
    ...workspace,
    table: "catalog_repository_github_apps",
    identity: "repository_id",
    applies: "next_call",
    receipt: "set_repository_github_app",
    move: { file: false, why: "this_installation" },
  },
  github_apps: {
    ...workspace,
    table: "github_apps",
    identity: "app_id",
    applies: "next_call",
    receipt: "set_github_app",
    move: { file: false, why: ["this_installation", "secret"] },
  },
});
