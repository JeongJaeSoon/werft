import { type ExecutionRef, ExecutionRoomError } from "@werft-ai/platform";
import type { DockerClient } from "./docker-client.ts";

/**
 * Refuses a launch whose network does not exist yet while the daemon holds
 * `limit` networks carrying `label`, of any installation. Every one is a
 * bridge the daemon (on macOS, its VM's vmnet too) sets up and tears down,
 * and a daemon fed them faster than it removes them stops answering. One
 * that is already there — a replacement coming back to it — costs nothing
 * more. Only checked here, so two hosts on one daemon can each pass it
 * before either creates: the ceiling may be passed by as many hosts as
 * share it, never by one.
 */
export async function assertNetworkRoom(
  client: Pick<DockerClient, "inspectNetwork" | "listNetworks">,
  ref: ExecutionRef,
  network: { name: string; label: string; limit: number | undefined },
): Promise<void> {
  if (network.limit === undefined) return;
  if ((await client.inspectNetwork(network.name)) !== null) return;
  const held = (await client.listNetworks([`${network.label}=true`])).length;
  if (held >= network.limit) {
    throw new ExecutionRoomError(
      ref,
      `the Docker daemon holds ${held} worker networks, at EXECUTION_NETWORK_LIMIT ${network.limit}`,
    );
  }
}
