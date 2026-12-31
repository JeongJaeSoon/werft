import {
  type GetAgentSpokeFirstResponse,
  SPOKE_FIRST_WINDOW_DAYS,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
  requirePermitted,
} from "../access-control/index.ts";
import type { ConversationViewer } from "../access-control/ports/conversation-access.ts";

export interface SpokeFirstStore {
  /**
   * What the agent said first in the last `windowDays` days, in the channels
   * `viewer` may see; null when it is in none of them.
   */
  counts(input: {
    workspaceId: string;
    agentId: string;
    viewer: ConversationViewer;
    windowDays: number;
  }): Promise<GetAgentSpokeFirstResponse["counts"]>;
}

/** How what an agent said first was taken, for whoever may read the agent. */
export function createSpokeFirstService(deps: {
  authorization: AuthorizationPolicy;
  store: SpokeFirstStore;
}) {
  const { authorization, store } = deps;
  return {
    async getAgentSpokeFirst(
      caller: Caller,
      agentId: string,
    ): Promise<GetAgentSpokeFirstResponse> {
      await requirePermitted(authorization, caller, "agent.read", {
        kind: "agent",
        id: agentId,
      });
      return {
        window_days: SPOKE_FIRST_WINDOW_DAYS,
        counts: await store.counts({
          workspaceId: caller.ownerId,
          agentId,
          viewer: await conversationViewerFor(authorization, caller, [agentId]),
          windowDays: SPOKE_FIRST_WINDOW_DAYS,
        }),
      };
    },
  };
}

export type SpokeFirstService = ReturnType<typeof createSpokeFirstService>;
