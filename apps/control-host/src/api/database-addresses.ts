import { isIP } from "node:net";
import {
  DatabaseServerAddressesError,
  type DatabaseServerAddressesProblem,
} from "@werft-ai/db";
import { hostKey } from "./oidc/registered-network.ts";

const bare = (host: string) => host.replace(/^\[|\]$/g, "");

/**
 * The component of this installation that `DATABASE_URL` names, or null
 * when it names none: an address, a socket path, or a host the deployment
 * does not list as its own (a managed database, one the operator runs).
 * Told by the name as written, never by what a name resolves to. Only a
 * database the deployment itself runs is asked for its server's addresses;
 * another is held off by its name and what the name answers with.
 */
export function databaseComponent(
  databaseUrl: string,
  components: readonly string[] | null,
): string | null {
  const host = bare(URL.parse(databaseUrl)?.hostname ?? "");
  if (host === "" || isIP(host) !== 0) return null;
  const key = hostKey(host);
  if (key === null) return null;
  for (const entry of components ?? []) {
    const name = entry.replace(/\?$/, "");
    if (isIP(bare(name)) === 0 && hostKey(name) === key) return name;
  }
  return null;
}

/**
 * The database server's addresses for `createInstallationHosts` to ask at
 * each call: read anew every time, with nothing kept for a read that
 * fails. `changed` is told the addresses whenever they differ from the
 * last ones read, the first time too; `failed` once each time reading
 * starts to fail, or fails another way. `problem` is what the last read
 * found wrong, for the refusal that follows it, and null after one that
 * read; given the `failures` counted before a call, null as well unless a
 * read has failed since, so a call that asked for nothing is not told of an
 * older failure.
 */
export function createDatabaseAddresses(deps: {
  read: () => Promise<readonly string[]>;
  changed: (addresses: readonly string[]) => void;
  failed: (problem: DatabaseServerAddressesProblem) => void;
}): {
  read: () => Promise<readonly string[] | null>;
  failures: () => number;
  problem: (since?: number) => DatabaseServerAddressesProblem | null;
} {
  let failures = 0;
  let last: string | null = null;
  let problem: DatabaseServerAddressesProblem | null = null;
  return {
    read: async () => {
      let addresses: readonly string[];
      try {
        addresses = await deps.read();
      } catch (error) {
        const found =
          error instanceof DatabaseServerAddressesError
            ? error.problem
            : "unreadable";
        if (found !== problem) deps.failed(found);
        problem = found;
        failures += 1;
        return null;
      }
      problem = null;
      const sorted = [...new Set(addresses)].sort();
      const spelled = sorted.join(",");
      if (spelled !== last) deps.changed(sorted);
      last = spelled;
      return addresses;
    },
    failures: () => failures,
    problem: (since = -1) => (failures > since ? problem : null),
  };
}
