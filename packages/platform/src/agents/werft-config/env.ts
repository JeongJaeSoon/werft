import { envNameProblem } from "@werft-ai/contracts";
import { sanitizeText } from "@werft-ai/system";

export type EnvSkipReason =
  | "invalid_name"
  | "reserved"
  | "secret_name"
  | "looks_secret";

/** A line that was left out. The value is never kept. */
export interface SkippedEnv {
  readonly name: string;
  readonly reason: EnvSkipReason;
}

// A login in a URL whose host is this machine: a database inside the session.
const LOCAL_LOGIN =
  /([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#]*@(?=(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/?#\s]|$))/gi;

/**
 * Whether `NAME=value` is a line the log's redaction rules would change. A
 * login in a URL to this machine is not held against it, but what the login
 * holds is still looked at on its own.
 *
 * The same rules as the instructions' secret-line check, which is not on main
 * yet: when it is, this becomes `secretLikeLines(...).length > 0`.
 */
function looksSecret(name: string, value: string): boolean {
  const logins: string[] = [];
  const rest = value.replace(LOCAL_LOGIN, (match, scheme: string) => {
    logins.push(match.slice(scheme.length, -1));
    return scheme;
  });
  return [`${name}=${rest}`, ...logins].some(
    (text) => sanitizeText(text) !== text,
  );
}

function reasonToSkip(
  name: string,
  value: string,
  connectionNames: ReadonlySet<string>,
): EnvSkipReason | null {
  const problem = envNameProblem(name);
  if (problem === "invalid") return "invalid_name";
  if (problem === "reserved") return "reserved";
  if (connectionNames.has(name)) return "secret_name";
  return looksSecret(name, value) ? "looks_secret" : null;
}

/**
 * The lines of a repository's `env` a session may take. A line is left out
 * when its name is not a variable name, is one the platform sets, is the name
 * of a secret an API connection of the workspace gives the session, or its
 * value looks like a secret.
 */
export function usableEnv(
  env: Readonly<Record<string, string>>,
  options: { readonly connectionNames: ReadonlySet<string> },
): { env: Record<string, string>; skipped: SkippedEnv[] } {
  const usable: Record<string, string> = {};
  const skipped: SkippedEnv[] = [];
  for (const [name, value] of Object.entries(env)) {
    const reason = reasonToSkip(name, value, options.connectionNames);
    if (reason === null) usable[name] = value;
    else skipped.push({ name: name.slice(0, 64), reason });
  }
  return { env: usable, skipped };
}
