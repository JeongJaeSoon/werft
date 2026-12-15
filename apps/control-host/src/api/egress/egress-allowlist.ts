import {
  createPostgresEgressDestinationStore,
  type Database,
  type EgressAllowlistCarry,
} from "@werft-ai/db";
import type {
  StructuredLogger,
  TracingSettings,
} from "@werft-ai/observability";
import { type EndpointNetwork, egressHostOf } from "@werft-ai/platform";
import { carryListed } from "../installation/connection-network.ts";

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

/**
 * The worker gateway as the compose file and its example named it on this
 * list before the egress proxy read WORKER_GATEWAY_URL for it: wiring, not
 * an address anyone allowed.
 */
const OLD_GATEWAY_DEFAULTS = ["api:3200", "host.docker.internal:3200"];

/**
 * Once at the API's start, as the egress proxy reads it no more:
 * EGRESS_PRIVATE_ALLOWLIST into every workspace's allowed addresses as
 * private ones, the same reach the list gave every workspace before. Left
 * out quietly: the worker gateway and the trace ingest, which the proxy
 * opens by its own WORKER_GATEWAY_URL and TRACE_INGEST_URL. Left out and named by its place in the list, never
 * by host: an entry that is no exact host:port, the trace collector's
 * host, and one that does not resolve to private addresses none of them
 * the installation's own, as the console would refuse it. Until the
 * installation's hosts are known it asks again, and on `stop` it carries
 * nothing, so the next start asks again. Returns the operator's notes.
 */
export async function carryPrivateAllowlist(deps: {
  env: Readonly<Record<string, string | undefined>>;
  collectorHost: string | null;
  network: (endpoint: string) => Promise<EndpointNetwork>;
  store: {
    carryEnvAllowlist(
      entries: readonly { host: string; port: number }[],
      network: "private",
    ): Promise<EgressAllowlistCarry>;
  };
  wait?: (ms: number) => Promise<void>;
  stop?: AbortSignal;
}): Promise<string[]> {
  const items = (deps.env.EGRESS_PRIVATE_ALLOWLIST ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  if (items.length === 0) return [];
  const gateway = new Set(OLD_GATEWAY_DEFAULTS);
  for (const value of [
    deps.env.WORKER_GATEWAY_URL,
    deps.env.TRACE_INGEST_URL,
  ]) {
    const at = URL.parse(value ?? "");
    if (at === null) continue;
    const port = at.port || (at.protocol === "https:" ? "443" : "80");
    gateway.add(`${normalizeEgressHost(at.hostname)}:${port}`);
  }
  const named: { at: number; host: string; port: number }[] = [];
  const skipped: number[] = [];
  const collectors: number[] = [];
  items.forEach((item, index) => {
    const [entry] = parseEgressAllowlist(item);
    const host = entry === undefined ? null : egressHostOf(entry.host);
    if (entry === undefined || host === null) skipped.push(index + 1);
    else if (host === deps.collectorHost) collectors.push(index + 1);
    else if (
      !gateway.has(`${host}:${entry.port}`) &&
      !named.some((one) => one.host === host && one.port === entry.port)
    )
      named.push({ at: index + 1, host, port: entry.port });
  });
  const notes: string[] = [];
  if (skipped.length > 0) {
    notes.push(
      `EGRESS_PRIVATE_ALLOWLIST entries ${skipped.join(", ")} are no exact host:port and were not carried into the allowed addresses; add what they should open in the console`,
    );
  }
  if (collectors.length > 0) {
    notes.push(
      `EGRESS_PRIVATE_ALLOWLIST entries ${collectors.join(", ")} name the trace collector's host and were not carried: agents send spans through the installation, never to the collector directly`,
    );
  }
  const picked: { host: string; port: number }[] = [];
  const { left } = await carryListed(
    named,
    ({ host, port }) =>
      `https://${host.includes(":") ? `[${host}]` : host}:${port}/`,
    ({ at }) => String(at),
    async ({ host, port }) => {
      picked.push({ host, port });
      return { outcome: "carried" };
    },
    {
      privateHosts: named.map(({ host, port }) => `${host}:${port}`),
      network: deps.network,
      ...(deps.wait === undefined ? {} : { wait: deps.wait }),
      ...(deps.stop === undefined ? {} : { stop: deps.stop }),
    },
  );
  if (deps.stop?.aborted === true) return notes;
  if (left.length > 0) {
    notes.push(
      `EGRESS_PRIVATE_ALLOWLIST entries ${left.join(", ")} do not resolve to private addresses outside the installation and were not carried into the allowed addresses; add what they should open in the console`,
    );
  }
  if (picked.length === 0) {
    notes.push("EGRESS_PRIVATE_ALLOWLIST is no longer read; remove it");
    return notes;
  }
  const carry = await deps.store.carryEnvAllowlist(picked, "private");
  notes.push(
    carry.outcome === "carried"
      ? `EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of ${carry.workspaces} workspaces (${carry.added} added) as private ones and is no longer read; remove it`
      : carry.outcome === "already_carried"
        ? "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses before, is not carried again and is no longer read; remove it"
        : "EGRESS_PRIVATE_ALLOWLIST is no longer read; the first API start after a workspace exists carries it into the allowed addresses",
  );
  return notes;
}

/** Starts the carry above, not awaited, its notes logged as warnings. */
export function carryPrivateAllowlistOnStart(deps: {
  db: Database;
  env: Readonly<Record<string, string | undefined>>;
  tracing: TracingSettings | undefined;
  network: (endpoint: string) => Promise<EndpointNetwork>;
  logger: Pick<StructuredLogger, "warn">;
  stop: AbortSignal;
}): void {
  void carryPrivateAllowlist({
    env: deps.env,
    collectorHost:
      deps.tracing === undefined
        ? null
        : egressHostOf(new URL(deps.tracing.endpoint).hostname),
    network: deps.network,
    store: createPostgresEgressDestinationStore(deps.db),
    stop: deps.stop,
  })
    .then((notes) => {
      for (const note of notes) deps.logger.warn(note, {});
    })
    .catch((error: unknown) => {
      deps.logger.warn("EGRESS_PRIVATE_ALLOWLIST was not carried", {
        error_name: error instanceof Error ? error.name : typeof error,
      });
    });
}
