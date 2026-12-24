import type { ConversationThreadMessage } from "./conversation-read-tool-store.ts";

/** A channel's posts as the chat gives them, read with the agent's own app. */
export interface ChannelPostReader {
  /**
   * The id of the channel a person calls by this name, among the public ones
   * and those the app is in; null for none.
   */
  channelIdOf(input: {
    workspaceId: string;
    agentId: string;
    name: string;
  }): Promise<string | null | "unavailable">;
  /**
   * The newest `size` of the channel's posts between two moments, each named
   * as a post's ts is, oldest first. Whether they may be read is not asked
   * here: the caller judged it.
   */
  posts(input: {
    workspaceId: string;
    agentId: string;
    teamId: string;
    channelId: string;
    after: string;
    before: string;
    size: number;
  }): Promise<
    | {
        outcome: "read";
        name: string;
        posts: ConversationThreadMessage[];
        /** Left out: a guest's, a stranger's, or one whose author is not known. */
        withheld: number;
        /** The oldest post looked at when the period has older ones. */
        earlierBefore: string | null;
      }
    | { outcome: "unavailable" }
  >;
  /**
   * The posts of public channels a search finds, the nearest first, with the
   * pass of the person's own call; of one channel alone when it is named.
   * `off`: the app may not search yet. `expired`: the pass is no longer good.
   */
  search(input: {
    workspaceId: string;
    agentId: string;
    teamId: string;
    pass: string;
    query: string;
    channelId: string | null;
  }): Promise<
    | { outcome: "found"; posts: FoundChannelPost[] }
    | { outcome: "off" | "expired" | "rate_limited" | "unavailable" }
  >;
}

export type FoundChannelPost = ConversationThreadMessage & {
  channel: { id: string; name: string | null };
};
