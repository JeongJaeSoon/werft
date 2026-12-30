import type { SharedChannelUse } from "../access-control/index.ts";
import type { AgentBudgetStore } from "../agents/ports/agent-budget-store.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import { budgetTakesAgentWork, budgetTakesAskedWork } from "../limits/index.ts";
import type { ChannelSharingNow } from "../surface/index.ts";
import {
  type PlaceMembers,
  personInPlace,
} from "../surface/ports/person-in-place.ts";
import type { FollowUpPlaceRead } from "./follow-up-pass.ts";
import type { DueInThread, FollowUpBlock } from "./ports/follow-up-store.ts";

/**
 * Reads, for a due follow-up, what its store cannot: whether the agent
 * runs (active, with a release), someone administers it, its own budget
 * takes the work and its provider its connection; whether another
 * organization shares its channel now; and, in a private channel, whether the
 * one who asked is in it now, asked of Slack. The store judges these with the rest,
 * in its own order. The channel's listen setting is not asked: a person's
 * call set the follow-up.
 */
export function followUpPlaces(deps: {
  agents: Pick<AgentStore, "get">;
  budgets: Pick<AgentBudgetStore, "get">;
  /** Whether the provider's refusal of the connection or model stands. */
  providerRefused(call: {
    connectionId: string;
    model: string;
  }): Promise<boolean>;
  door: PlaceMembers;
  sharingOf: ChannelSharingNow;
}) {
  /** `use`: what waking there does, where another organization shares it. */
  return async (
    { followUp, asked, channelId, binding }: DueInThread,
    use: SharedChannelUse = "call",
  ): Promise<FollowUpPlaceRead> => {
    const { workspaceId, agentId, askedBy } = followUp;
    const detail = await deps.agents.get(workspaceId, agentId);
    const release = detail?.active_settings ?? null;
    const stopped: FollowUpBlock | null =
      detail === null || detail.agent.status !== "active" || release === null
        ? "agent_stopped"
        : detail.agent.without_manager
          ? "no_admin"
          : null;
    if (release === null || stopped !== null) {
      return { block: stopped, asker: null, sharing: null, release };
    }
    const sharing =
      channelId === null || binding === null
        ? null
        : await deps.sharingOf(
            { ...binding, workspaceId, agentId, channelId },
            use,
          );
    // Asked only where it is judged: a private channel's follow-up.
    const asker =
      channelId === null || binding === null
        ? "open"
        : await personInPlace(deps.door, {
            workspaceId,
            agentId,
            place: { kind: "channel", channelId, private: binding.private },
            person: { ...askedBy, installationId: binding.installationId },
          });
    const { model } = release.runtime_config_snapshot;
    const takesIt = asked ? budgetTakesAskedWork : budgetTakesAgentWork;
    const block = !takesIt(await deps.budgets.get(workspaceId, agentId))
      ? "budget_refused"
      : (await deps.providerRefused({
            connectionId: release.connection_id,
            model: typeof model === "string" ? model : "",
          }))
        ? "provider_refused"
        : null;
    return { block, asker: asker === "open" ? null : asker, sharing, release };
  };
}
