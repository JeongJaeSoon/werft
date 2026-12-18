import type { PrivateChannelPlace } from "../sessions/ports/session-share-store.ts";

/**
 * A routine's run passes the door of the channel its routine posts in, as the
 * routine's agent, for a decision on one session, and passes no other: the
 * channel and the agent are the routine row's, read at this decision. A bot
 * and an installation that names no routine pass none. Whether the one who
 * made the routine is still in the channel is asked before each run opens,
 * where Slack can be asked.
 */
export function routineRunSeen(
  routineChannelId: string | undefined,
  keyAgentId: string | undefined,
  places: readonly PrivateChannelPlace[],
  mode: "inline" | "cached",
): string[] {
  if (routineChannelId === undefined || mode !== "inline") return [];
  const same = (a: string | undefined, b: string) =>
    a !== undefined && a.toLowerCase() === b.toLowerCase();
  const mine = (place: PrivateChannelPlace) =>
    place.channelId === routineChannelId && same(keyAgentId, place.agentId);
  return places.filter(mine).map((place) => place.conversationId);
}
