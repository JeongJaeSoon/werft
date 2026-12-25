import {
  type BootstrapClaimResponse,
  envNameProblem,
  GITHUB_STAND_IN_NAMES,
} from "@werft-ai/contracts";

type Variables = Readonly<Record<string, string>>;

/**
 * Splits the claim's variables by who may see them: a repository file is
 * untrusted, so its values reach the agent's commands and never the engine.
 * The names are rechecked here even if an older API admitted one.
 */
export function sessionEnvironments(
  entries: BootstrapClaimResponse["session_environment"],
): { sessionEnvironment?: Variables; shellEnvironment?: Variables } {
  const connections = new Set(
    entries
      ?.filter((entry) => entry.source === "api_connection")
      .map((entry) => entry.name),
  );
  const accepted = (entries ?? []).filter(
    ({ name, value, source }) =>
      (envNameProblem(name) === null ||
        (source === "api_connection" &&
          GITHUB_STAND_IN_NAMES.includes(name))) &&
      !value.includes("\0") &&
      Buffer.byteLength(value) <= 4096 &&
      (source === "api_connection" || !connections.has(name)),
  );
  const valuesOf = (source: "api_connection" | "repository_file") => {
    const own = accepted.filter((entry) => entry.source === source);
    return own.length
      ? Object.fromEntries(own.map(({ name, value }) => [name, value]))
      : undefined;
  };
  const engine = valuesOf("api_connection");
  const shell = valuesOf("repository_file");
  return {
    ...(engine === undefined ? {} : { sessionEnvironment: engine }),
    ...(shell === undefined ? {} : { shellEnvironment: shell }),
  };
}
