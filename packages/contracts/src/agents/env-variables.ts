import { z } from "zod";

// What is left of user variables, which a workspace or an agent registered and
// a session's engine process received as environment: the name rules (also the
// rules for an API connection's environment names), the table's constants and
// what reads what older builds stored. The platform sets its own names
// (credentials, proxy, git, loader), so a user name may not collide with them.

export const ENV_VARIABLE_NAME_PATTERN = "^[A-Z][A-Z0-9_]{0,63}$";
export const ENV_VARIABLE_VALUE_MAX_BYTES = 48 * 1024;

/** Set by the platform itself: credentials, settings, git, loaders. */
export const ENV_RESERVED_PREFIXES = [
  "ANTHROPIC_",
  "CLAUDE_",
  "WORKER_",
  "EGRESS_",
  "BUN_",
  "AWS_",
  "GIT_",
  "SSL_",
  "GITHUB_",
  "GH_",
  "LD_",
  "DYLD_",
] as const;

/** Run code, bypass the egress proxy, change which TLS roots are trusted or
 * move where libpq connects. */
export const ENV_RESERVED_NAMES = [
  "PATH",
  "HOME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_PATH",
  "BASH_ENV",
  "ENV",
  "SHELLOPTS",
  "BASHOPTS",
  "PS4",
  "GCONV_PATH",
  "LOCPATH",
  "IFS",
  "UID",
  "EUID",
  "PPID",
  "RANDOM",
  "SRANDOM",
  "OPTIND",
  "HISTCMD",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "PGHOST",
  "PGHOSTADDR",
  "PGSERVICE",
  "PGSERVICEFILE",
  "PGSYSCONFDIR",
] as const;

/**
 * The engine version whose setting names the two lists below were read from.
 * After an engine bump, look through its new names for ones that change cost,
 * compaction, time limits or tools, then move this.
 */
export const ENGINE_NAMES_CHECKED_AT = "0.3.334";

export const ENGINE_SETTING_PREFIXES = ["DISABLE_PROMPT_CACHING"] as const;

/** What a turn costs and how the engine behaves. */
export const ENGINE_SETTING_NAMES = [
  "API_FORCE_IDLE_TIMEOUT",
  "API_TIMEOUT_MS",
  "DISABLE_AUTO_COMPACT",
  "DISABLE_COMPACT",
  "DISABLE_INTERLEAVED_THINKING",
  "ENABLE_BETA_TRACING_DETAILED",
  "ENABLE_CLAUDEAI_MCP_SERVERS",
  "ENABLE_ENHANCED_TELEMETRY_BETA",
  "ENABLE_LSP_TOOL",
  "ENABLE_MCP_LARGE_OUTPUT_FILES",
  "ENABLE_PROMPT_CACHING_1H_BEDROCK",
  "ENABLE_SESSION_BACKGROUNDING",
  "ENABLE_SESSION_PERSISTENCE",
  "ENABLE_STUB_TOOLS",
  "ENABLE_TOOL_SEARCH",
  "FALLBACK_FOR_ALL_PRIMARY_MODELS",
  "FORCE_PROMPT_CACHING_5M",
  "MAX_MCP_OUTPUT_TOKENS",
  "MAX_STRUCTURED_OUTPUT_RETRIES",
  "MAX_THINKING_TOKENS",
  "MCP_CONNECTION_NONBLOCKING",
  "MCP_CONNECT_TIMEOUT_MS",
  "MCP_REMOTE_SERVER_CONNECTION_BATCH_SIZE",
  "MCP_SERVER_CONNECTION_BATCH_SIZE",
  "MCP_TIMEOUT",
  "MCP_TOOL_TIMEOUT",
  "MCP_TRUNCATION_PROMPT_OVERRIDE",
  "TASK_MAX_OUTPUT_LENGTH",
  "USE_API_CONTEXT_MANAGEMENT",
  "USE_BUILTIN_RIPGREP",
] as const;

export const ENV_NAME_PROBLEM_VALUES = ["invalid", "reserved"] as const;
export type EnvNameProblem = (typeof ENV_NAME_PROBLEM_VALUES)[number];

const namePattern = new RegExp(ENV_VARIABLE_NAME_PATTERN);
const reservedNames = new Set<string>(ENV_RESERVED_NAMES);

/**
 * Why `name` may not be a variable, or null. A lowercase name is invalid, not
 * folded to upper case, so the lowercase twins of the proxy variables
 * (`http_proxy`) can never be registered either.
 */
export function envNameProblem(name: string): EnvNameProblem | null {
  if (!namePattern.test(name)) return "invalid";
  if (
    reservedNames.has(name) ||
    ENV_RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix))
  ) {
    return "reserved";
  }
  return null;
}

/**
 * What `gh` and most scripts read a GitHub token from. Reserved, so no one
 * registers them: the platform alone sets them, to a stand-in.
 */
export const GITHUB_STAND_IN_NAMES: readonly string[] = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
];

export const ENV_VARIABLE_KIND_VALUES = ["plain", "secret"] as const;

/**
 * The names a card said it took, `capabilities.env`. Read and stored, since a
 * saved card's content hash covers it, but nothing acts on the names.
 */
export const cardEnvDeclarationSchema = z
  .array(
    z
      .object({
        // The shape only, so a card that names a reserved name still reads.
        name: z
          .string()
          .regex(namePattern, "must be an upper-case variable name"),
      })
      .strict(),
  )
  .refine(
    (entries) => new Set(entries.map((e) => e.name)).size === entries.length,
    "env must not repeat a name",
  );
