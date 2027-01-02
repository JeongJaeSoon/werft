/** Whether someone is in a channel now; `unconfirmed` where that is not known. */
export interface ChannelAskable {
  membership(input: {
    workspaceId: string;
    agentId: string;
    channelId: string;
    userId: string;
  }): Promise<"member" | "not_member" | "unconfirmed">;
}

/** Who asked for work, and the private channels its session sits behind. */
export type AskerBehindChannels = {
  userId: string;
  channelIds: readonly string[];
};

/** Whether they are in each of those now; who is no person is asked nothing. */
export async function askerInChannels(
  members: ChannelAskable,
  {
    asker,
    workspaceId,
    agentId,
  }: {
    asker: AskerBehindChannels | null;
    workspaceId: string;
    agentId: string;
  },
): Promise<"yes" | "no" | "unconfirmed"> {
  if (asker === null) return "yes";
  for (const channelId of asker.channelIds) {
    const membership = await members.membership({
      workspaceId,
      agentId,
      channelId,
      userId: asker.userId,
    });
    if (membership === "not_member") return "no";
    if (membership === "unconfirmed") return "unconfirmed";
  }
  return "yes";
}
