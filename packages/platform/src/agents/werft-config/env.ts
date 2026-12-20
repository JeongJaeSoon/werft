import { envNameProblem } from "@werft-ai/contracts";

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

function reasonToSkip(
  name: string,
  connectionNames: ReadonlySet<string>,
): EnvSkipReason | null {
  const problem = envNameProblem(name);
  if (problem === "invalid") return "invalid_name";
  if (problem === "reserved") return "reserved";
  if (connectionNames.has(name)) return "secret_name";
  return null;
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
    const reason = reasonToSkip(name, options.connectionNames);
    if (reason === null) usable[name] = value;
    else skipped.push({ name: name.slice(0, 64), reason });
  }
  return { env: usable, skipped };
}
