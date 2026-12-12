import { z } from "zod";

import { agentIdSchema } from "../shared/index.ts";

// User variables: what a workspace or an agent registered and a session's
// engine process received as environment. Nothing registers one any more; what
// is left reads the copies sessions took. The platform sets its own names
// (credentials, proxy, git, loader), so a user name may not collide with them.
// The constants live here because the session accept in `db` and the claim
// judge the same name.

export const ENV_VARIABLE_NAME_PATTERN = "^[A-Z][A-Z0-9_]{0,63}$";
export const ENV_VARIABLE_VALUE_MAX_BYTES = 48 * 1024;
/** A secret shorter than this cannot be told from a word when scrubbed. */
export const ENV_SECRET_MIN_BYTES = 8;
/** All values of one session together, in UTF-8 bytes. */
export const ENV_SESSION_VALUES_MAX_BYTES = 128 * 1024;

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

export const ENV_VALUE_PROBLEM_VALUES = [
  "invalid_text",
  "too_large",
  "too_short_secret",
] as const;
export type EnvValueProblem = (typeof ENV_VALUE_PROBLEM_VALUES)[number];

// ignoreBOM keeps a leading U+FEFF: it is text, and decoding must not drop it.
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Why `value` may not be stored, or null. Counts UTF-8 bytes, not characters,
 * since the limit is what lands in the process environment. A lone surrogate
 * is not valid UTF-8, so it is refused rather than replaced.
 */
export function envValueProblem(
  value: string,
  kind: "plain" | "secret",
): EnvValueProblem | null {
  if (value.includes("\0")) return "invalid_text";
  const bytes = new TextEncoder().encode(value);
  try {
    // Encoding replaced a lone surrogate with U+FFFD; the round trip differs.
    if (strictUtf8.decode(bytes) !== value) return "invalid_text";
  } catch {
    return "invalid_text";
  }
  if (bytes.byteLength > ENV_VARIABLE_VALUE_MAX_BYTES) return "too_large";
  if (kind === "secret" && bytes.byteLength < ENV_SECRET_MIN_BYTES) {
    return "too_short_secret";
  }
  return null;
}

export const envVariableNameSchema = z
  .string()
  .regex(namePattern, "must be an upper-case variable name")
  .refine((name) => envNameProblem(name) !== "reserved", {
    message: "is a name the platform sets itself",
  });

export const ENV_VARIABLE_KIND_VALUES = ["plain", "secret"] as const;
export const envVariableKindSchema = z.enum(ENV_VARIABLE_KIND_VALUES);

/** A secret is never read back, so no shape that is read may carry its value. */
const NO_SECRET_VALUE = "a secret variable carries no value";
const holdsNoSecretValue = (entry: {
  kind: string;
  value?: string | undefined;
}) => entry.kind !== "secret" || entry.value === undefined;

/** Where a name's value came from, narrowest scope first when they overlap. */
export const ENV_VARIABLE_SCOPE_VALUES = ["workspace", "agent"] as const;
export const envVariableScopeSchema = z.enum(ENV_VARIABLE_SCOPE_VALUES);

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

// A value reaches the process environment only as text, so one string per name.
const valueSchema = z.string().superRefine((value, ctx) => {
  const problem = envValueProblem(value, "plain");
  if (problem === "invalid_text" || problem === "too_large") {
    ctx.addIssue({ code: "custom", message: problem });
  }
});

/** `runtime_config.env`: absent when the session has no variables. */
export const runtimeEnvSchema = z
  .record(envVariableNameSchema, valueSchema)
  .refine((env) => Object.keys(env).length > 0, "env must not be empty");

export const deleteEnvVariableResponseSchema = z
  .object({
    /** Agents that received the value and sessions not closed yet. */
    affected_agents: z.number().int().nonnegative(),
    open_sessions: z.number().int().nonnegative(),
  })
  .strict();
export type DeleteEnvVariableResponse = z.infer<
  typeof deleteEnvVariableResponseSchema
>;

// The path parameters of the variable routes, which answer 410 until they are
// removed (the deletes still clear a value) and are still documented.
const variableNameParam = z.string().min(1);
export const workspaceVariableParamsSchema = z.object({
  name: variableNameParam,
});
export const agentVariableParamsSchema = z.object({
  id: agentIdSchema,
  name: variableNameParam,
});

// ---- Session start -------------------------------------------------------

/**
 * `sessions.env_start`: the names a session took when it was accepted. A plain
 * entry holds its value so claims, retries and restores replay it; a secret
 * entry holds none, only the version that was current. Not strict, so a later
 * field does not make an older image refuse the snapshot.
 */
export const envStartEntrySchema = z
  .object({
    name: envVariableNameSchema,
    scope: envVariableScopeSchema,
    kind: envVariableKindSchema,
    version: z.number().int().positive(),
    value: z.string().optional(),
  })
  .refine(holdsNoSecretValue, NO_SECRET_VALUE);
export const envStartSchema = z.object({
  entries: z.array(envStartEntrySchema),
  /** Names left out for a reason the requester must not see. */
  skipped: z.array(envVariableNameSchema),
});
export type EnvStart = z.infer<typeof envStartSchema>;

/** Why a session's variables were refused (`reject_session_env` receipt). */
export const ENV_REFUSAL_VALUES = [
  "unresolved",
  "not_granted",
  "reserved_name",
  "too_large",
  "runtime_unsupported",
] as const;
export const envRefusalSchema = z.enum(ENV_REFUSAL_VALUES);
export type EnvRefusal = z.infer<typeof envRefusalSchema>;
