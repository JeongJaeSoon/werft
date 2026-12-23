import type { TimelineQuery, TimelineResponse } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";
import type {
  TimelineEvent,
  TimelinePosition,
  TimelineStore,
} from "./ports/timeline-store.ts";
import { viewerFor } from "./session-viewer.ts";

const before = (a: TimelinePosition, b: TimelinePosition): number =>
  a.at !== b.at
    ? a.at > b.at
      ? -1
      : 1
    : a.kind !== b.kind
      ? a.kind > b.kind
        ? -1
        : 1
      : a.id === b.id
        ? 0
        : a.id > b.id
          ? -1
          : 1;

/**
 * What happened in a workspace, newest first, for a person signed in.
 * Sessions show as the session list shows them; a conversation's replies
 * only to those who may read the agent's conversation turns. Nothing from a
 * private channel or a DM, whoever reads.
 */
export function createTimelineService(deps: {
  authorization: AuthorizationPolicy;
  store: TimelineStore;
}) {
  const { authorization, store } = deps;
  return {
    async read(
      caller: Caller,
      userId: string,
      query: TimelineQuery,
    ): Promise<TimelineResponse> {
      const until = query.until ?? (await store.now()).toISOString();
      // One more than a page from each source tells whether another follows.
      const window = {
        workspaceId: caller.ownerId,
        since: query.since,
        until,
        agentId: query.agent_id ?? null,
        outcome: query.outcome ?? null,
        cursor: query.cursor,
        limit: query.limit + 1,
      };
      const everyAgent = await wouldAllow(
        authorization,
        caller,
        "conversation_turn.read",
        { kind: "workspace", id: caller.ownerId },
      );
      const { viewer } = await viewerFor(authorization, caller);
      const [sessions, replies] = await Promise.all([
        store.sessionEvents({ ...window, viewer }),
        store.conversationReplies({ ...window, userId, everyAgent }),
      ]);
      const merged: TimelineEvent[] = [...sessions, ...replies].sort((a, b) =>
        before(a.position, b.position),
      );
      const page = merged.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map((event) => event.item),
        next_cursor:
          merged.length > query.limit && last !== undefined
            ? store.cursorOf(last.position)
            : null,
        as_of: until,
      };
    },
  };
}

export type TimelineService = ReturnType<typeof createTimelineService>;
