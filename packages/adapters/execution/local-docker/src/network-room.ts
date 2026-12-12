import { type ExecutionRef, ExecutionRoomError } from "@werft-ai/platform";
import { LABELS } from "./backend.ts";
import { DockerApiError, type DockerClient } from "./docker-client.ts";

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
 * there — a replacement coming back to it — costs nothing more. A host's
 * backend lets one launch at a time through this check and its network
 * create. Only checked here, so two hosts on one daemon can each pass it
 * before either creates:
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
