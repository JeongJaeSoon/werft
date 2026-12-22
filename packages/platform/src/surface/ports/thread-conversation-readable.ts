/**
 * Where the agent's conversation in a thread with no work stands: a turn of
 * its topic out answering, or the oldest one waiting its turn and for how
 * many seconds; null when none is either, or the thread has no topic.
 */
export interface ThreadConversationReadable {
  conversationTurnOf(thread: {
    agentId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
  }): Promise<
    { state: "answering" } | { state: "waiting"; seconds: number } | null
  >;
}
