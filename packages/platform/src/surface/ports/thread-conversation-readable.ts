import type { SurfaceOutboxEntry } from "../../ports/surface-outbox-store.ts";

/** A Slack thread of the agent's, by its team, channel and root ts. */
export type AgentThread = {
  agentId: string;
  teamId: string;
  channelId: string;
  threadTs: string;
};

/**
 * Where the agent's conversation in a thread with no work stands. `turn`: a
 * turn of its topic out answering, or the oldest one waiting its turn and
 * for how many seconds; null when none is either, or the thread has no
 * topic. `muted`: `!mute` keeps its answers out of the thread. Of that turn,
 * `retrying`: the run it is on, where an earlier one failed; `late`: a
 * mention still waiting `MENTION_TURN_LATE_LINE_MS` after it came in.
 */
export interface ThreadConversationReadable {
  conversationOf(thread: AgentThread): Promise<{
    turn:
      | ({ retrying?: number } & (
          | { state: "answering" }
          | { state: "waiting"; seconds: number; late?: true }
        ))
      | null;
    muted: boolean;
  }>;
}

/**
 * Mutes or unmutes the agent's conversation in a thread with no work. A
 * channel thread with no topic gets one to mute; a DM thread's is only
 * found, its topic naming a person. `changed`: it was the other way; `same`:
 * so already, or nothing to unmute; `no_topic`: a DM thread with none,
 * nothing written.
 */
export interface ThreadConversationMutable {
  setConversationMuted(
    thread: AgentThread & { workspaceId: string; dm: boolean },
    muted: boolean,
  ): Promise<"changed" | "same" | "no_topic">;
}

export interface ThreadHandoffsStoppable {
  /**
   * Stops the work the agent handed to others from the thread's conversation
   * for this Slack user, no one else's, and writes `line` with it. True as
   * well where that line is written already: the same post, read again.
   */
  stopHandedOn(
    thread: AgentThread,
    slackUserId: string,
    line: SurfaceOutboxEntry | null,
  ): Promise<boolean>;
}
