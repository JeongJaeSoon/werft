import { z } from "zod";
import {
  defineSettingLists,
  defineSettings,
} from "../shared/setting-definition.ts";

export const SLACK_SETTINGS = defineSettings({
  slack_events_address: {
    // Null: worked out from where the console is.
    schema: z.string().nullable(),
    default: null,
    scope: "installation",
    change: "installation.settings.manage",
    applies: "now",
    receipt: "update_slack_settings",
    store: { table: "slack_settings", columns: ["events_public_url"] },
    move: { file: false, why: "this_installation" },
  },
});

export const SLACK_SETTING_LISTS = defineSettingLists({
  slack_apps: {
    table: "slack_apps",
    identity: "app_id",
    scope: "workspace",
    change: "workspace.manage",
    applies: "now",
    receipt: "set_slack_secret",
    move: { file: false, why: ["this_installation", "secret"] },
  },
  slack_config_tokens: {
    table: "slack_config_tokens",
    identity: "workspace_id",
    scope: "workspace",
    change: "workspace.manage",
    applies: "now",
    receipt: "set_slack_secret",
    move: { file: false, why: "secret" },
  },
});
