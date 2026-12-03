import { isIP } from "node:net";
import {
  type ContainerSummary,
  DockerClient,
} from "@werft-ai/execution-local-docker";
import type { SchedulerExecution } from "./config.ts";

/** The labels compose puts on every container it makes. */
const PROJECT_LABEL = "com.docker.compose.project";
const SERVICE_LABEL = "com.docker.compose.service";

export type InspectedServices = {
  /** The compose project this scheduler is a service of. */
  project: string;
  services: ReadonlySet<string>;
};

/**
 * The services of this scheduler's own compose project that say nothing of
 * their addresses (maintenance, the conversation runtime, a one-shot, the
 * database, the local object store), as the deployment renders them and
 * never from the operator's values: `INSTALLATION_INSPECTED_SERVICES`, and
 * the project in `INSTALLATION_INSPECTED_PROJECT`. Unset or empty, the
 * deployment has nothing to read them from: null. Throws on services with
 * no project, which would be read from every project on the daemon or from
 * none.
 */
export function inspectedServicesFromEnv(
  env: Record<string, string | undefined>,
): InspectedServices | null {
  const services = new Set(
    (env.INSTALLATION_INSPECTED_SERVICES ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ""),
  );
  if (services.size === 0) return null;
  const project = env.INSTALLATION_INSPECTED_PROJECT?.trim() ?? "";
  if (project === "") {
    throw new Error(
      "INSTALLATION_INSPECTED_SERVICES is set and INSTALLATION_INSPECTED_PROJECT is not: the scheduler cannot tell which compose project's containers are this installation's",
    );
  }
  return { project, services };
}

/**
 * Every address those services' containers hold now, on whatever network:
 * one a container took on a network attached while it runs among them. Only
 * containers of the project are asked for, and of them only the named
 * services: a server of the operator's in the same project is not the
 * installation's and is not told. Throws when a running container's
 * networks cannot be read: fewer addresses than it holds are not told as
 * all of them.
 */
export async function inspectedAddresses(
  docker: {
    listContainers(labels: string[]): Promise<ContainerSummary[]>;
  },
  { project, services }: InspectedServices,
): Promise<string[]> {
  const addresses = new Set<string>();
  for (const container of await docker.listContainers([
    `${PROJECT_LABEL}=${project}`,
  ])) {
    const labels = container.Labels ?? {};
    // The daemon's filter is asked for the project; what it gave is held
    // to it all the same.
    if (labels[PROJECT_LABEL] !== project) continue;
    if (!services.has(labels[SERVICE_LABEL] ?? "")) continue;
    const networks = container.NetworkSettings?.Networks;
    if (networks === undefined || networks === null) {
      if (container.State !== "running") continue;
      throw new Error(
        "A running container's networks are not in the daemon's listing",
      );
    }
    for (const network of Object.values(networks)) {
      for (const address of [network?.IPAddress, network?.GlobalIPv6Address]) {
        // Unset, the daemon says an empty string, or words that are none.
        if (typeof address === "string" && isIP(address) !== 0) {
          addresses.add(address);
        }
      }
    }
  }
  return [...addresses];
}

/**
 * How often the containers are read: an address one took on a network
 * attached while it runs is unknown to the API for this long and the
 * report's way.
 */
export const INSPECT_WATCH_MS = 1_000;

/**
 * What reads those addresses for this scheduler, or null where the
 * deployment names nothing to inspect. Throws where it names services and
 * the backend is not the local daemon: there is nothing to read them from,
 * and the API would wait on a report that never comes.
 */
export function inspectedReaderFor(
  env: Record<string, string | undefined>,
  execution: SchedulerExecution,
): (() => Promise<string[]>) | null {
  const services = inspectedServicesFromEnv(env);
  if (services === null) return null;
  if (execution.backend !== "local_docker") {
    throw new Error(
      "INSTALLATION_INSPECTED_SERVICES needs EXECUTION_BACKEND=local_docker: no other backend has a daemon to read the services' containers from",
    );
  }
  const { apiVersion, dockerHost, requestTimeoutMs } = execution.docker;
  const docker = new DockerClient(dockerHost, apiVersion, {
    timeoutMs: requestTimeoutMs,
  });
  return () => inspectedAddresses(docker, services);
}
