import type { ChannelSharingNow } from "../surface/index.ts";
import type { ChannelGuestsReadable } from "../surface/ports/channel-kind-readable.ts";

/**
 * Whether everyone in the channel is known to be of the workspace, asked as
 * turning an agent's account on there asks it: false for a guest, someone of
 * another organization, and whatever cannot be told.
 */
export const onlyMembersIn = async (
  deps: {
    sharingOf: ChannelSharingNow;
    guestsIn: ChannelGuestsReadable["guestsIn"];
  },
  channel: Parameters<ChannelSharingNow>[0],
): Promise<boolean> =>
  (await deps.sharingOf(channel, "recall")) === "internal" &&
  (await deps.guestsIn(
    channel.workspaceId,
    channel.agentId,
    channel.channelId,
  )) === "absent";

/**
 * Whether a routine no guest is to know of says nothing in its channel now:
 * its runs go on with no line and no thread there, and members read them in
 * the console. A direct message is its person's alone.
 */
export const keptOffChannel = async (
  deps: Parameters<typeof onlyMembersIn>[0],
  closedToGuests: boolean,
  channel: Parameters<typeof onlyMembersIn>[1],
): Promise<boolean> =>
  closedToGuests &&
  !channel.channelId.startsWith("D") &&
  !(await onlyMembersIn(deps, channel));
