import {
  ENGINE_SETTING_NAMES,
  ENGINE_SETTING_PREFIXES,
  envNameProblem,
} from "@werft-ai/contracts";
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

const LEADING_URL = /^([a-z][a-z0-9+.-]{0,31}:\/\/)(\S+)/i;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Whitespace, control, format and ignorable characters.
const UNSEEN = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
// The passphrase of a client key. The log's rules only know `password` where a
// word starts.
const SSL_PASSWORD = /sslpassword=[^&]/;

// The login of a URL whose host is this machine (a database inside the
// session), as the URL parser reads the host: a backslash can move it. libpq
// lets `host` and `hostaddr` in the query replace that host, even after a `#`,
// and `service` name a file entry that adds one.
function localLogin(scheme: string, rest: string): string | null {
  const query = new URLSearchParams(rest.slice(rest.indexOf("?") + 1));
  if (["host", "hostaddr", "service"].some((name) => query.has(name))) {
    return null;
  }
  let host: string;
  try {
    host = new URL(scheme + rest).hostname.toLowerCase();
  } catch {
    return null;
  }
  return LOCAL_HOSTS.has(host)
    ? (/^[^/?#]*(?=@)/.exec(rest)?.[0] ?? null)
    : null;
}

/**
 * Whether `NAME=value` is a line the log's redaction rules would change. A
 * login in a URL to this machine is not held against it when the value starts
 * with that URL, but what the login holds is still looked at on its own.
 *
 * The same rules as the instructions' secret-line check, which is not on main
 * yet: when it is, this becomes `secretLikeLines(...).length > 0`.
 */
function looksSecret(name: string, value: string): boolean {
  const logins: string[] = [];
  // A URL token ends at whitespace, but the parser reads on past most of it and
  // drops some unseen characters, so a value with any of them gets no pass.
  const rest = UNSEEN.test(value)
    ? value
    : value.replace(LEADING_URL, (match, scheme: string, tail: string) => {
        const login = localLogin(scheme, tail);
        if (login === null) return match;
        logins.push(login);
        return scheme + tail.slice(login.length + 1);
      });
  return (
    SSL_PASSWORD.test(value) ||
    [`${name}=${rest}`, ...logins].some((text) => sanitizeText(text) !== text)
  );
}

// These make a tool run code or read its settings from the workspace. Neither a
// repository file nor a secret value of an API connection may use them.
const BLOCKED_PREFIXES = [
  "XDG_",
  "NPM_CONFIG_",
  "PERL5",
  "SSH_",
  "BASH_",
  ...ENGINE_SETTING_PREFIXES,
];
const BLOCKED_NAMES = new Set([
  "PYTHONHOME",
  "PYTHONUSERBASE",
  "RUBYOPT",
  "RUBYLIB",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "RUSTC_WRAPPER",
  "RUSTC_WORKSPACE_WRAPPER",
  "RUSTFLAGS",
  "CARGO_HOME",
  "GRADLE_USER_HOME",
  "MVNW_REPOURL",
  "GOFLAGS",
  "GOENV",
  "MAKEFLAGS",
  "OPENSSL_CONF",
  "OPENSSL_MODULES",
  "PROMPT_COMMAND",
  "PAGER",
  "EDITOR",
  "VISUAL",
  "LESSOPEN",
  "LESSCLOSE",
  "RIPGREP_CONFIG_PATH",
  ...ENGINE_SETTING_NAMES,
]);

function nameReason(name: string): "invalid_name" | "reserved" | null {
  const problem = envNameProblem(name);
  if (problem === "invalid") return "invalid_name";
  return problem === "reserved" ||
    BLOCKED_NAMES.has(name) ||
    BLOCKED_PREFIXES.some((prefix) => name.startsWith(prefix))
    ? "reserved"
    : null;
}

/** The names of a file's `env` that no session can take, whoever reads it. */
export function unusableEnvNames(
  env: Readonly<Record<string, string>>,
): string[] {
  return Object.keys(env)
    .filter((name) => nameReason(name) !== null)
    .map((name) => name.slice(0, 64));
}

function reasonToSkip(
  name: string,
  value: string,
  connectionNames: ReadonlySet<string>,
): EnvSkipReason | null {
  const named = nameReason(name);
  if (named) return named;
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
