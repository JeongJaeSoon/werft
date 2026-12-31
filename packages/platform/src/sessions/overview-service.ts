import type {
  ListConversationRepliesQuery,
  ListConversationRepliesResponse,
  OverviewQuery,
  OverviewResponse,
} from "@werft-ai/contracts";
import type { CheckedForWorkspace } from "@werft-ai/system";
import type { ConversationChannels } from "../access-control/index.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
  routineNameFor,
  signedInUser,
  wouldAllow,
} from "../access-control/index.ts";
import type { OverviewReader, OverviewStore } from "./ports/overview-store.ts";
import { viewerFor } from "./session-viewer.ts";

/**
 * What a workspace did today and what stands now, for a person signed in: a
 * workspace owner reads it of every agent, anyone else of the agents they
 * administer.
 */
export function createOverviewService(deps: {
  authorization: AuthorizationPolicy;
  store: OverviewStore;
  channels: ConversationChannels;
  /** By the masking rules of the workspace. */
  checked?: CheckedForWorkspace;
}) {
  const { authorization, store } = deps;

  async function readerOf(
    caller: Caller,
    userId: string,
  ): Promise<OverviewReader> {
    const [everyAgent, { viewer }] = await Promise.all([
      wouldAllow(authorization, caller, "conversation_turn.read", {
        kind: "workspace",
        id: caller.ownerId,
      }),
      viewerFor(authorization, caller),
    ]);
    return {
      workspaceId: caller.ownerId,
      userId,
      everyAgent,
      viewer,
      conversationViewer: await conversationViewerFor(
        authorization,
        caller,
        viewer.agentIds,
      ),
    };
  }

  return {
    async read(
      caller: Caller,
      userId: string,
      { since }: OverviewQuery,
    ): Promise<OverviewResponse> {
      const read = await store.read(await readerOf(caller, userId), since);
      return {
        ...read,
        stopped_routines: await Promise.all(
          read.stopped_routines.map(async ({ nameShownTo, ...routine }) => ({
            ...routine,
            name: await routineNameFor(
              deps.checked,
              caller.ownerId,
              { name: routine.name, nameShownTo },
              signedInUser(caller),
            ),
          })),
        ),
      };
    },

    async replies(
      caller: Caller,
      userId: string,
      query: ListConversationRepliesQuery,
    ): Promise<ListConversationRepliesResponse> {
      const reader = await readerOf(caller, userId);
      const page = await store.replies(reader, {
        since: query.since,
        agentId: query.agent_id ?? null,
        cursor: query.cursor,
        limit: query.limit,
      });
      const channels = await deps.channels(
        caller,
        page.items.map(({ item, channelId }) =>
          channelId === null ? null : { agentId: item.agent.id, channelId },
        ),
      );
      return {
        items: page.items.map(({ item }, index) => ({
          ...item,
          slack_channel: channels[index] ?? null,
        })),
        next_cursor: page.nextCursor,
        people: page.people,
      };
    },
  };
}

export type OverviewService = ReturnType<typeof createOverviewService>;
