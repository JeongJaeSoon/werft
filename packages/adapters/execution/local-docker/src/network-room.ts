import { type ExecutionRef, ExecutionRoomError } from "@werft-ai/platform";
import { LABELS } from "./backend.ts";
import type { DockerClient } from "./docker-client.ts";

/**
 * Refuses a launch whose network does not exist yet while the daemon holds
 * `limit` worker networks, of any installation. Every one is a bridge the
 * daemon (on macOS, its VM's vmnet too) sets up and tears down, and a daemon
 * fed them faster than it removes them stops answering. One that is already
 * there — a replacement coming back to it — costs nothing more. Only checked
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
