import {
  allowedEgressAddressesByWorkspace,
  createPostgresEgressDestinationStore,
  type Database,
  savedRedirectHosts,
} from "@werft-ai/db";
import { egressAddressRefusal } from "@werft-ai/platform";
import { egressCredentialRoutesOf } from "./egress-credential-route.ts";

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

function normalizeEgressHost(host: string): string {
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

/**
 * What a skill's gate compares a script's hosts with, as text: the hosts the
 * skill's workspace allows to all its agents. The proxy's one destination
 * of its own, the worker gateway, is the installation's API, which no
 * script is told it may call. The proxy's own verdict also reads the port
 * and the address the name resolves to, so a host listed here is shown as
 * allowlisted, not as reachable.
 */
export function skillGateHosts(
  db: Database,
): (workspaceId: string) => Promise<ReadonlySet<string>> {
  const rows = createPostgresEgressDestinationStore(db);
  return async (workspaceId) => new Set(await rows.workspaceHosts(workspaceId));
}

/** `host:port` as hostPortOf writes a URL's, IPv6 without brackets. */
export const entryHostPort = (entry: EgressAllowlistEntry): string =>
  `${entry.host}:${entry.port}`;

type ConsoleRules = {
  objectStoreUrl: string | null;
  resolve: (host: string) => Promise<string[]>;
  collectorHost: string | null;
};

/**
 * The console's judgment of an address: each workspace's credential routes,
 * the package download hosts as saved, and what the name resolves to.
 */
function consoleJudge(db: Database, rules: ConsoleRules) {
  const credential = egressCredentialRoutesOf(db, rules.objectStoreUrl);
  let redirect: Promise<string[]> | undefined;
  const judged = {
    credentialRoute: credential.route,
    credentialHosts: credential.hosts,
    routedHost: credential.routed,
    redirectHosts: () => {
      redirect ??= savedRedirectHosts(db);
      return redirect;
    },
    resolve: rules.resolve,
    collectorHost: rules.collectorHost,
  };
  return async (workspaceId: string, host: string, port: number) => {
    const rule = await egressAddressRefusal(judged, workspaceId, host, port);
    return "refused" in rule ? rule.refused : null;
  };
}

/** A saved allowed address the console would refuse now, and why. */
export type SavedAddressRefusal = {
  host: string;
  reason: (typeof SAVED_REFUSALS)[number];
};

const SAVED_REFUSALS = [
  "credential_route_host",
  "packages_redirect_host",
  "resolves_to_private",
] as const;

const savedRefusal = (
  reason: string | null,
): reason is SavedAddressRefusal["reason"] =>
  (SAVED_REFUSALS as readonly (string | null)[]).includes(reason);

/**
 * The saved allowed addresses, public and private, of every workspace that
 * the console would refuse there now as a credential route's host, a
 * package download host or a name that resolves to a private address: kept
 * from before, by a carry of an old list or an add before the address
 * became one. Each `host:port` once; the rows stay for an admin to remove.
 * Every row is judged at once, and each name is resolved once.
 */
export async function savedAddressRefusals(
  db: Database,
  rules: ConsoleRules,
): Promise<SavedAddressRefusal[]> {
  const answers = new Map<string, Promise<string[]>>();
  const judge = consoleJudge(db, {
    ...rules,
    resolve: (host) => {
      let answer = answers.get(host);
      if (answer === undefined) {
        answer = rules.resolve(host);
        answers.set(host, answer);
      }
      return answer;
    },
  });
  const rows = await allowedEgressAddressesByWorkspace(db);
  const found = new Map<string, SavedAddressRefusal>();
  await Promise.all(
    rows.map(async ({ workspaceId, host, port }) => {
      const reason = await judge(workspaceId, host, port);
      if (savedRefusal(reason)) {
        const at = `${host.includes(":") ? `[${host}]` : host}:${port}`;
        found.set(`${at} ${reason}`, { host: at, reason });
      }
    }),
  );
  return [...found.values()].sort(
    (x, y) => x.host.localeCompare(y.host) || x.reason.localeCompare(y.reason),
  );
}
