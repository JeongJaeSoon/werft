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

/** Run code, bypass the egress proxy or change which TLS roots are trusted. */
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
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "PYTHONPATH",
  "PYTHONSTARTUP",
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

/**
 * Why an older build refused a session's variables (`reject_session_env`
 * receipt, `VARIABLE_REFUSED` attention). Nothing refuses one now; stored rows
 * still read.
 */
export const ENV_REFUSAL_VALUES = [
  "unresolved",
  "not_granted",
  "reserved_name",
  "too_large",
  "runtime_unsupported",
] as const;
export const envRefusalSchema = z.enum(ENV_REFUSAL_VALUES);
