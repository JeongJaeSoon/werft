import {
  createPostgresEgressDestinationStore,
  type Database,
} from "@werft-ai/db";

/**
 * One entry of an egress allowlist value (`host:port,[v6]:port`), read the
 * way the egress proxy's parseDestinations reads it: trimmed, empty entries
 * dropped, the host unbracketed, without a trailing dot and lowercased.
 * The proxy refuses to start on an entry without a host or a valid port;
 * here such an entry is dropped, so it allows nothing.
 */
export type EgressAllowlistEntry = {
  readonly host: string;
  readonly port: number;
};

export function normalizeEgressHost(host: string): string {
  return host
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "")
    .toLowerCase();
}

export function parseEgressAllowlist(
  raw: string | undefined,
): EgressAllowlistEntry[] {
  return (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .flatMap((entry) => {
      const separator = entry.startsWith("[")
        ? entry.indexOf("]:") + 1
        : entry.lastIndexOf(":");
      if (separator <= 0) return [];
      const host = normalizeEgressHost(entry.slice(0, separator));
      const port = Number(entry.slice(separator + 1));
      if (host === "" || !Number.isInteger(port) || port < 1 || port > 65_535) {
        return [];
      }
      return [{ host, port }];
    });
}

/** The allowlists a worker's own traffic is held to, as the api is given them. */
export const WORKER_EGRESS_LISTS = [
  "EGRESS_PRIVATE_ALLOWLIST",
  "EGRESS_ALLOWLIST",
] as const;

/**
 * What a skill's gate compares a script's hosts with, as text: the
 * installation's floor (EGRESS_PRIVATE_ALLOWLIST) and the hosts the skill's
 * workspace allows to all its agents. Not EGRESS_ALLOWLIST: migrate carried
 * it into every workspace's rows. The proxy's own verdict also reads the
 * port and the address the name resolves to, so a host listed here is shown
 * as allowlisted, not as reachable.
 */
export function skillGateHosts(
  db: Database,
  env: Readonly<Record<string, string | undefined>>,
): (workspaceId: string) => Promise<ReadonlySet<string>> {
  const rows = createPostgresEgressDestinationStore(db);
  return async (workspaceId) =>
    new Set([
      ...parseEgressAllowlist(env.EGRESS_PRIVATE_ALLOWLIST).map(
        (entry) => entry.host,
      ),
      ...(await rows.workspaceHosts(workspaceId)),
    ]);
}

/** `host:port` as hostPortOf writes a URL's, IPv6 without brackets. */
export const entryHostPort = (entry: EgressAllowlistEntry): string =>
  `${entry.host}:${entry.port}`;
