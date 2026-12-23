import type { AgentBudgetStore } from "../agents/ports/agent-budget-store.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import type { ChannelSharingNow } from "../surface/index.ts";
import type { ConversationChannelDoor } from "./conversation-read-tools.ts";
import type { FollowUpPassDeps } from "./follow-up-pass.ts";
import type { FollowUpBlock } from "./ports/follow-up-store.ts";

/**
 * Reads, for a due follow-up, what its store cannot: whether the agent
 * runs (active, with a release), someone administers it, its own budget
 * takes its own work and its provider its connection; whether another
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
  door: ConversationChannelDoor;
  sharingOf: ChannelSharingNow;
}): FollowUpPassDeps["placeOf"] {
  return async ({ followUp, channelId, binding }) => {
    const { workspaceId, agentId, askedBy } = followUp;
    const detail = await deps.agents.get(workspaceId, agentId);
    const release = detail?.active_release ?? null;
    const stopped: FollowUpBlock | null =
      detail === null || detail.agent.status !== "active" || release === null
        ? "agent_stopped"
        : detail.agent.ownerless
          ? "no_admin"
          : null;
    if (release === null || stopped !== null) {
      return { block: stopped, asker: null, sharing: null, release };
    }
    const sharing =
      channelId === null || binding === null
        ? null
        : await deps.sharingOf({ ...binding, workspaceId, agentId, channelId });
    // Asked only where it is judged: a private channel's follow-up.
    const asker =
      channelId === null || binding === null || !binding.private
        ? null
        : askedBy.kind === "user"
          ? await deps.door.membership({
              workspaceId,
              agentId,
              channelId,
              userId: askedBy.id,
            })
          : await deps.door.slackMembership({
              workspaceId,
              agentId,
              channelId,
              installationId: binding.installationId,
              slackUserId: askedBy.id,
            });
    const { model } = release.runtime_config_snapshot;
    const block = !budgetTakesAgentWork(
      await deps.budgets.get(workspaceId, agentId),
    )
      ? "budget_refused"
      : (await deps.providerRefused({
            connectionId: release.connection_id,
            model: typeof model === "string" ? model : "",
          }))
        ? "provider_refused"
        : null;
    return { block, asker, sharing, release };
  };
}
