import type { ExecutionRef } from "@werft-ai/platform";
import {
  GATEWAY_MODE,
  GATEWAY_MODE_OPTION,
  LABELS,
  NetworkIsolationError,
  networkNameFor,
} from "./backend.ts";
import type { ContainerInspect, NetworkInspect } from "./docker-client.ts";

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
