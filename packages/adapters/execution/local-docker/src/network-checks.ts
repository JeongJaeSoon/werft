import { CodedError, type ExecutionRef } from "@werft-ai/platform";
import { LABELS, NetworkIsolationError, networkNameFor } from "./backend.ts";
import type {
  ContainerInspect,
  ContainerSummary,
  DockerClient,
  NetworkInspect,
} from "./docker-client.ts";

/**
 * Without it even an internal bridge holds an address for the host (the
 * IPAM gateway), and whatever the host serves on that address or on a
 * wildcard is one hop from the worker, proxy or not. `isolated` leaves the
 * host no address on the network at all. Docker 28 (API 1.48) is the first
 * to know the mode.
 */
export const GATEWAY_MODE_OPTION =
  "com.docker.network.bridge.gateway_mode_ipv4";
export const GATEWAY_MODE = "isolated";
export const GATEWAY_MODE_MIN_API = [1, 48] as const;

/**
 * The daemon predates the gateway mode that keeps the host off a worker's
 * network. Refused rather than warned about: without it every host process
 * on a wildcard address is inside the worker's reach, and nothing here
 * could tell which of those matter. No opt-out yet — no supported target
 * runs Docker older than 28; one that has to is the trigger for adding it.
 */
export class GatewayModeUnsupportedError extends CodedError {
  constructor(readonly apiVersion: string) {
    super(
      "EXECUTION_UNSUPPORTED",
      `Docker API ${apiVersion} cannot give a worker network ${GATEWAY_MODE_OPTION}=${GATEWAY_MODE}; ` +
        `Docker 28 (API ${GATEWAY_MODE_MIN_API.join(".")}) or later is required`,
    );
  }
}

/**
 * What is wrong with a network under this execution's network name, or null
 * when it is exactly the one this host would create. A null `ref` judges
 * the installation's shared network (`sharedNetwork`).
 */
export function workerNetworkProblem(
  network: NetworkInspect,
  ref: ExecutionRef | null,
  installationId: string,
): string | null {
  const labels = network.Labels ?? {};
  if (ref === null) {
    const name = networkNameFor(
      { executionId: "", generation: 0 },
      installationId,
      true,
    );
    if (network.Name !== name) {
      return `carries the shared network's labels under another name than ${name}`;
    }
    if (
      labels[LABELS.workerNetwork] !== "true" ||
      labels[LABELS.installation] !== installationId ||
      labels[LABELS.sharedNetwork] !== "true"
    ) {
      return `is not this installation's shared worker network (installation=${labels[LABELS.installation] ?? "<none>"})`;
    }
    return networkShapeProblem(network);
  }
  const name = networkNameFor(ref, installationId);
  if (network.Name !== name) {
    return `carries this execution's labels under another name than ${name}`;
  }
  if (
    labels[LABELS.workerNetwork] !== "true" ||
    labels[LABELS.installation] !== installationId ||
    labels[LABELS.executionId] !== ref.executionId ||
    labels[LABELS.generation] !== String(ref.generation)
  ) {
    return (
      `is not this execution's (installation=${labels[LABELS.installation] ?? "<none>"}, ` +
      `execution=${labels[LABELS.executionId] ?? "<none>"}, generation=${labels[LABELS.generation] ?? "<none>"})`
    );
  }
  return networkShapeProblem(network);
}

/** Internal bridge, IPv4 only, no host address: what every worker network is created as. */
function networkShapeProblem(network: NetworkInspect): string | null {
  if (network.Driver !== "bridge")
    return `uses driver ${network.Driver}, not bridge`;
  if (!network.Internal) {
    return "is not internal; a worker on it could reach the host and the LAN directly";
  }
  if (network.EnableIPv6 === true) {
    return "has IPv6 enabled, an address family this host does not check";
  }
  return hostAddressProblem(network);
}

/**
 * Whether the host holds an address on the network. Both halves are asked:
 * the option is what was requested, and a daemon that does not know it
 * records it anyway; the missing gateway is what took effect.
 */
function hostAddressProblem(network: NetworkInspect): string | null {
  const mode = network.Options?.[GATEWAY_MODE_OPTION];
  const gateways = (network.IPAM?.Config ?? [])
    .map((entry) => entry.Gateway ?? "")
    .filter((gateway) => gateway !== "");
  if (mode !== GATEWAY_MODE || gateways.length > 0) {
    return (
      `gives the host an address on it (${GATEWAY_MODE_OPTION}=${mode ?? "<unset>"}, ` +
      `gateway ${gateways.join(", ") || "<none>"}); a worker on it reaches host processes on that address or a wildcard`
    );
  }
  return null;
}

/**
 * A container of this launch that is attached anywhere but its own network
 * — another network besides, or a network of the same name that has since
 * been recreated — reaches what that network reaches. It is never adopted.
 */
export function assertOnlyOn(
  container: ContainerInspect,
  network: NetworkInspect,
): void {
  const problem = onlyOnProblem(container, network);
  if (problem !== null) {
    throw new NetworkIsolationError(
      network.Name,
      `${problem}; the container is not adopted`,
    );
  }
}

export function onlyOnProblem(
  container: ContainerInspect,
  network: NetworkInspect,
): string | null {
  const attached = Object.entries(container.NetworkSettings?.Networks ?? {});
  const [only] = attached;
  if (
    attached.length === 1 &&
    only !== undefined &&
    only[0] === network.Name &&
    (only[1].NetworkID === undefined ||
      only[1].NetworkID === "" ||
      only[1].NetworkID === network.Id)
  ) {
    return null;
  }
  return `is not the only network ${container.Name} is attached to (${
    attached
      .map(([name]) => name)
      .sort()
      .join(", ") || "none"
  })`;
}

/** Members outside `allowed`, by name, sorted for a stable message. */
export function strangersIn(
  members: Map<string, string>,
  allowed: Set<string>,
): string[] {
  return [...members]
    .filter(([id]) => !allowed.has(id))
    .map(([, name]) => name)
    .sort();
}

/**
 * Everything attached to the network, id → name: the running endpoints the
 * inspect lists and, from `listed`, the stopped or never-started containers
 * it leaves out, which rejoin the moment they start.
 */
export function membersFrom(
  network: NetworkInspect,
  listed: ContainerSummary[],
): Map<string, string> {
  const members = new Map<string, string>();
  for (const [id, member] of Object.entries(network.Containers ?? {})) {
    members.set(id, member.Name);
  }
  for (const container of listed) {
    members.set(
      container.Id,
      container.Names[0]?.replace(/^\//, "") ?? container.Id,
    );
  }
  return members;
}

/** How often a network is read before a member is called a stranger. */
const NETWORK_READINGS = 5;
const NETWORK_READING_PAUSE_MS = 100;
/** A container in any other state has no business holding an endpoint. */
const ENDPOINT_HOLDING_STATES = new Set(["created", "running"]);

/**
 * A member the inspect keys `ep-<endpoint id>`, as it does while the
 * container is joining or leaving the endpoint, and the container it was
 * taken for.
 */
export type EndpointMember = {
  by: "endpoint_id" | "name";
  container: string;
  key: string;
};

export type NetworkReadingLog = (
  message: string,
  fields: Record<string, unknown>,
) => void;

/**
 * The container of `ours` an `ep-` member belongs to, from the listing of
 * the same reading only. The endpoint id ties them when the listing shows
 * one; the name only when that container shows none, so a container that
 * holds another endpoint on this network is never taken for this one.
 */
function endpointOwner(
  key: string,
  name: string,
  network: NetworkInspect,
  listed: ContainerSummary[],
  ours: (container: ContainerSummary) => boolean,
): EndpointMember | null {
  const endpoint = key.startsWith("ep-") ? key.slice("ep-".length) : "";
  if (endpoint === "") return null;
  const endpointOf = (container: ContainerSummary) =>
    container.NetworkSettings?.Networks?.[network.Name]?.EndpointID ?? "";
  const byEndpoint = listed.find(
    (container) => endpointOf(container) === endpoint,
  );
  const container =
    byEndpoint ??
    listed.find(
      (candidate) =>
        endpointOf(candidate) === "" &&
        candidate.Names.some((listedName) => listedName === `/${name}`),
    );
  if (
    container === undefined ||
    !ours(container) ||
    !ENDPOINT_HOLDING_STATES.has(container.State)
  ) {
    return null;
  }
  return {
    by: byEndpoint === undefined ? "name" : "endpoint_id",
    container: container.Id,
    key,
  };
}

/**
 * Members of the network outside `allowed` and the containers `ours` takes.
 * A reading is one inspect and the listing after it, and is judged on its
 * own: the one listing says both who is on the network and which of them
 * are ours, so a container created meanwhile is never in one answer and
 * missing from the other. For a moment the inspect names a container that
 * is starting or leaving by its endpoint; such a member is ours only if
 * this reading lists its container as ours and still created or running.
 * A reading with a stranger in it is taken again, inspect and listing both,
 * and only a whole reading without one passes: a stranger that stays is in
 * every reading, under whatever name.
 */
export async function strangersOnNetwork(
  client: Pick<DockerClient, "inspectNetwork" | "listContainersOn">,
  network: NetworkInspect,
  allowed: Set<string>,
  ours: (container: ContainerSummary) => boolean,
  debug: NetworkReadingLog = () => {},
): Promise<string[]> {
  let read: NetworkInspect | null = network;
  let strangers: string[] = [];
  for (let reading = 1; reading <= NETWORK_READINGS; reading += 1) {
    if (reading > 1) {
      await Bun.sleep(NETWORK_READING_PAUSE_MS);
      read = await client.inspectNetwork(network.Id);
      if (read === null) {
        throw new NetworkIsolationError(
          network.Name,
          "vanished while its members were read",
        );
      }
    }
    const listed = await client.listContainersOn(network);
    const members = membersFrom(read, listed);
    const known = new Set([
      ...allowed,
      ...listed.filter(ours).map((container) => container.Id),
    ]);
    for (const [key, name] of members) {
      if (known.has(key)) continue;
      const owner = endpointOwner(key, name, read, listed, ours);
      if (owner === null) continue;
      known.add(key);
      debug("Network member keyed by its endpoint taken for its container", {
        network: network.Name,
        reading,
        ...owner,
      });
    }
    strangers = strangersIn(members, known);
    if (strangers.length === 0) break;
  }
  return strangers;
}

/** Members of the shared network outside `allowed` and this installation's workers. */
export function sharedNetworkStrangers(
  client: Pick<DockerClient, "inspectNetwork" | "listContainersOn">,
  network: NetworkInspect,
  allowed: Set<string>,
  installationId: string,
  debug?: NetworkReadingLog,
): Promise<string[]> {
  return strangersOnNetwork(
    client,
    network,
    allowed,
    (container) =>
      container.Labels?.[LABELS.installation] === installationId &&
      (container.Labels?.[LABELS.executionId] ?? "") !== "",
    debug,
  );
}

/** `"1.48"` against `[1, 48]`; anything unparsable is not at least. */
export function apiAtLeast(
  version: string,
  [major, minor]: readonly [number, number],
): boolean {
  const match = /^(\d+)\.(\d+)$/.exec(version ?? "");
  if (match === null) return false;
  const found = [Number(match[1]), Number(match[2])] as const;
  return found[0] > major || (found[0] === major && found[1] >= minor);
}
