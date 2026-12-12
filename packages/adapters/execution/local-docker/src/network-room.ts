import { type ExecutionRef, ExecutionRoomError } from "@werft-ai/platform";
import { LABELS, networkNameFor } from "./backend.ts";
import type { LocalDockerBackendConfig } from "./config.ts";
import { DockerApiError, type DockerClient } from "./docker-client.ts";

type RoomClient = Pick<DockerClient, "inspectNetwork" | "listNetworks">;
type RoomConfig = Pick<
  LocalDockerBackendConfig,
  "installationId" | "networkLimit" | "sharedNetwork"
>;

/**
 * A backend's way through `assertNetworkRoom`. With `networkLimit` set, one
 * launch at a time goes from the check to `build` having created its
 * network: the scheduler sends several launches at once, and two that both
 * counted before either created would both be let in on one count. Without
 * it nothing is counted and nothing waits.
 */
export class NetworkRoom {
  private last: Promise<unknown> = Promise.resolve();
  private readonly building = new Set<string>();
  private readonly client: RoomClient;
  private readonly config: RoomConfig;

  constructor(client: RoomClient, config: RoomConfig) {
    this.client = client;
    this.config = config;
  }

  enter<T>(ref: ExecutionRef, build: () => Promise<T>): Promise<T> {
    const { installationId, networkLimit, sharedNetwork } = this.config;
    const turn = async () => {
      await assertNetworkRoom(this.client, ref, {
        name: networkNameFor(ref, installationId, sharedNetwork),
        installation: installationId,
        limit: networkLimit,
      });
      return build();
    };
    if (networkLimit === undefined) return turn();
    const built = this.last.then(turn);
    this.last = built.catch(() => undefined);
    return built;
  }

  /**
   * Runs a whole ensure with its worker network known as being built. From
   * the network's create to its container's, the network has no container,
   * which is what `reconcileNetworks` removes one for; the scheduler runs
   * that step while a rebuild's start is still out.
   */
  async during<T>(ref: ExecutionRef, ensure: () => Promise<T>): Promise<T> {
    const name = networkNameFor(ref, this.config.installationId);
    this.building.add(name);
    try {
      return await ensure();
    } finally {
      this.building.delete(name);
    }
  }

  /** Whether an ensure of this backend is building the named network. */
  builds(name: string): boolean {
    return this.building.has(name);
  }
}

/**
 * The daemon's words for a network create that found every predefined
 * address pool taken: its allocator before Docker 27 says the first
 * (NotFound, 404), from 27 on the second (InvalidParameter, 400). The status
 * moved between versions and means other refusals too, so the words decide.
 */
const ADDRESS_POOLS_USED_UP = [
  "could not find an available, non-overlapping IPv4 address pool among the defaults",
  "all predefined address pools have been fully subnetted",
];

/**
 * A network create refused because the daemon has no address left to give,
 * as room to wait for: nothing was built, and a worker network that goes
 * gives its subnet back. Any other refusal is not this, and null.
 */
export function addressPoolRoomError(
  ref: ExecutionRef,
  error: unknown,
): ExecutionRoomError | null {
  if (!(error instanceof DockerApiError)) return null;
  const words = ADDRESS_POOLS_USED_UP.find((w) => error.body.includes(w));
  if (words === undefined) return null;
  return new ExecutionRoomError(
    ref,
    `the Docker daemon has no network address left for a new worker network (${words})`,
  );
}

/**
 * Refuses a launch whose network does not exist yet while the daemon holds
 * `limit` worker networks, of any installation. Every one is a bridge the
 * daemon (on macOS, its VM's vmnet too) sets up and tears down, and a daemon
 * fed them faster than it removes them stops answering. One that is already
 * there — a replacement coming back to it — costs nothing more. A host
 * takes its launches through it one at a time (`NetworkRoom`). Only checked
 * here, so two hosts on one daemon can each pass it before either creates:
 * the ceiling may be passed by as many hosts as share it, never by one. The
 * reason says how many are this installation's, so an operator can tell a
 * full daemon from a full installation.
 */
export async function assertNetworkRoom(
  client: Pick<DockerClient, "inspectNetwork" | "listNetworks">,
  ref: ExecutionRef,
  network: { name: string; installation: string; limit: number | undefined },
): Promise<void> {
  if (network.limit === undefined) return;
  if ((await client.inspectNetwork(network.name)) !== null) return;
  const held = await client.listNetworks([`${LABELS.workerNetwork}=true`]);
  if (held.length >= network.limit) {
    const own = held.filter(
      (n) => n.Labels?.[LABELS.installation] === network.installation,
    ).length;
    throw new ExecutionRoomError(
      ref,
      `the Docker daemon holds ${held.length} worker networks (${own} of this installation), at EXECUTION_NETWORK_LIMIT ${network.limit}`,
    );
  }
}
