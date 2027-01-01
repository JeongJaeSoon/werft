// What the value of each setting is: its kind, its unit and its range. The
// server's schemas (setting-schema.ts), the console's fields and the table in
// docs/architecture/settings.md all read this. The console takes it as values,
// so it imports nothing but its own parts: no zod reaches the browser.
import { MEMORY_CEILING } from "./setting-choices.ts";
import type { SettingValue, SwitchValue } from "./setting-kind.ts";
import { CHECKED_VALUES } from "./setting-value-checked.ts";

export * from "./setting-kind.ts";
export {
  HOST_PORT,
  isHostPort,
  REMOVED_ENV_OF,
} from "./setting-value-checked.ts";

const SWITCH: SwitchValue = { kind: "switch" };

/** The value of every setting that is one value, by the setting's id. */
export const VALUES = {
  ...CHECKED_VALUES,
  web_search: SWITCH,
  public_web_read: SWITCH,
  new_agent_packages: SWITCH,
  web_fetch_preflight: SWITCH,
  channel_search: SWITCH,
  shared_channel_calls: SWITCH,
  shared_channel_tools: SWITCH,
  shared_channel_files: SWITCH,
  github_setup_skipped: { kind: "state" },
  audit_slack_text_hidden: SWITCH,
  kill_switch: { kind: "state" },
  slack_guest_enabled: SWITCH,
  permission_policy: { kind: "screen" },
  memory_ceiling: MEMORY_CEILING,
  github_ceiling: { kind: "group" },
  github_repository_ceiling: { kind: "screen" },
  github_packages_allowlist: { kind: "lines", max: 200 },
  github_packages_token: { kind: "secret" },
  github_oauth_client_secret: { kind: "secret" },
  // One of the Apps the workspace registered.
  github_user_link_app: { kind: "screen" },
  github_webhook_address: { kind: "address" },
  password_login: { kind: "state" },
  slack_events_address: { kind: "address" },
  budget_time_zone: { kind: "zone" },
} as const satisfies Record<string, SettingValue>;
export type SettingId = keyof typeof VALUES;
