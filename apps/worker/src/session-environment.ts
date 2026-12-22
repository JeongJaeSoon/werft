import {
  type BootstrapClaimResponse,
  envNameProblem,
} from "@werft-ai/contracts";

/** Recheck the names at the engine boundary even if an older API admitted one. */
export function engineSessionEnvironment(
  entries: BootstrapClaimResponse["session_environment"],
): Readonly<Record<string, string>> | undefined {
  if (!entries?.length) return undefined;
  const connections = new Set(
    entries
      .filter((entry) => entry.source === "api_connection")
      .map((entry) => entry.name),
  );
  const accepted = entries.filter(
    ({ name, value, source }) =>
      envNameProblem(name) === null &&
      !value.includes("\0") &&
      Buffer.byteLength(value) <= 4096 &&
      (source === "api_connection" || !connections.has(name)),
  );
  return accepted.length
    ? Object.fromEntries(accepted.map(({ name, value }) => [name, value]))
    : undefined;
}
