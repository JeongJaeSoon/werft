// Copies of the contract's rules: apps/web takes contracts as types only, and
// api/client.test.ts keeps each one equal to the contract.
export const PASSWORD_MIN_LENGTH = 12;
export const DISPLAY_NAME_MAX = 64;
export const INVITE_TOKEN_LENGTH = { min: 32, max: 256 } as const;
export const API_KEY_NAME_MAX = 64;
export const CREDENTIAL_LIFETIME_DAYS = { min: 1, max: 365 } as const;
export const API_KEY_APPLY_GRACE_DAYS = 30;
export const AGENT_DESCRIPTION_MAX_LENGTH = 2_000;
/** One rule's characters, a place's together, and how many rules it holds. */
export const AUTO_MODE_ALLOW_RULE_LIMITS = {
  rule: 1_024,
  total: 2_000,
  count: 50,
} as const;
export const REPOSITORY_INSTRUCTIONS_MAX_BYTES = 256 * 1024;
export const REPOSITORY_INSTRUCTIONS_WARN_LENGTH = 40_000;
/** Every request body but a workspace owner's console agent save. */
export const REQUEST_BODY_MAX_BYTES = 64 * 1024;
export const EMAIL_MAX = 254;
export const SETUP_LINK_TTL_HOURS = 24;
export const WORKSPACE_NAME_MAX = 120;
export const LOGIN_DOMAINS_MAX = 50;
export const LOGIN_DOMAIN_PATTERN =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/** A secret pasted from a provider: printable ASCII without spaces. */
export const SECRET_VALUE_LENGTH = { min: 8, max: 4096 } as const;
export const SECRET_VALUE_PATTERN = /^[\x21-\x7e]+$/;
export const GITHUB_APP_ID_MAX = 2_147_483_647;
export const REPOSITORY_BRANCH_MAX = 255;
export const REPOSITORY_BRANCH_PATTERN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
  /^(?![-/.])(?!.*\.\.)(?!.*@\{)(?!.*\/\/)(?!.*\/\.)(?!.*\/$)(?!.*\.lock$)[^\s\x00-\x1f\x7f~^:?*[\\]+$/;
export const MESSAGE_MAX_BYTES = 32 * 1024;
/** A one-to-one message, in characters. */
export const DM_TEXT_MAX = 16_000;
/** People, or teams, one session is shared with. */
export const SESSION_SHARE_TARGET_LIMIT = 100;
export const SESSION_TITLE_MAX_CHARS = 1024;
export const SESSION_TITLE_MAX_GRAPHEMES = 80;
export const WORKSPACE_MCP_RESERVED_NAMES: readonly string[] = [
  "github",
  "browser",
  "memory",
  "werft",
];
export const SLACK_INSTALL_CALLBACK = {
  state: /^[A-Za-z0-9_-]{1,512}$/,
  code: /^[A-Za-z0-9._-]{1,2048}$/,
  error: /^[a-z_]{1,64}$/,
} as const;
