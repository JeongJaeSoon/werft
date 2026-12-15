import type { TeamStore } from "../access-control/ports/team-store.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import type { ConversationChannelDoor } from "./conversation-read-tools.ts";
import type { FollowUpPassDeps } from "./follow-up-pass.ts";
import type { FollowUpBlock } from "./ports/follow-up-store.ts";

/**
 * Reads, for a due follow-up, what its store cannot: whether the agent
 * runs (active, with a release), someone administers it, and its team's
 * budget takes its own work; and, in a private channel, whether the one who
 * asked is in it now, asked of Slack. The store judges these with the rest,
 * in its own order. The channel's listen setting is not asked: a person's
 * call set the follow-up.
 */
export function followUpPlaces(deps: {
  agents: Pick<AgentStore, "get">;
  budgets: Pick<TeamStore, "getBudgetLimit">;
  door: ConversationChannelDoor;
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
    if (detail === null || stopped !== null) {
      return { block: stopped, asker: null, release };
    }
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
    const block = budgetTakesAgentWork(
      await deps.budgets.getBudgetLimit(
        workspaceId,
        detail.agent.managing_team_id,
      ),
    )
      ? null
      : "budget_refused";
    return { block, asker, release };
  };
}
