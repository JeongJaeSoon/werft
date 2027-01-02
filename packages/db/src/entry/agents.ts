import type { AgentStore, DeletionRecords } from "@werft-ai/platform";
import { createPostgresManagingTeamStoreWith as createManagingTeamStoreWith } from "../access-control/managing-team-change.ts";
import { createPostgresAgentBudgetStore as createAgentBudgetStoreWith } from "../agents/agent-budget.ts";
import { createPostgresAgentStore as createAgentStoreWith } from "../agents/agents.ts";
import { storePendingRecords } from "../deletion-records.ts";
import {
  agentOwnConnections,
  cutAgentOwnConnections,
} from "../extensions/api-connections/agent-own-connections.ts";
import {
  agentOwnRepositories,
  cutAgentRepositories,
} from "../github/agent-github.ts";
import { lockFolder, purgeAgentMemory } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  countRoutinesOn,
  countRoutinesStoppedByTeam,
  lockRoutinesOn,
  stopRoutinesOfTeam,
} from "../routines/team-change-routines.ts";
import {
  cancelAddressRequests,
  countAddressRequests,
} from "../sessions/egress-allow-requests.ts";
import {
  agentOwnAddresses,
  cutAgentAddresses,
} from "../sessions/egress-destinations.ts";
import {
  cancelRequestsOfTeamChange,
  countWaitingRequests,
  lockWaitingSessions,
} from "../sessions/team-change-requests.ts";
import { enqueueAddressRequestsCancelledDms } from "../surface/address-requests-cancelled-notices.ts";
import { agentLaterWork } from "../surface/agent-later-work.ts";
import { recheckBudgetHeldWaits } from "../waits/index.ts";
import { continuationSources } from "./parts.ts";

export * from "../agents/agent-budget.ts";
export * from "../agents/agent-emergency-stop.ts";
export { createPostgresAgentHistory } from "../agents/agent-history.ts";
export * from "../agents/agents.ts";
export { createPostgresAutoModeAllowRuleStore } from "../agents/auto-mode-allow-rules.ts";
export * from "../agents/builtin-tools.ts";
export * from "../agents/channel-search.ts";
export * from "../agents/dm-enabled.ts";
export * from "../agents/public-web-read.ts";
export { agentNameOf } from "../agents/release-agent-name.ts";
export * from "../agents/release-mcp.ts";
export * from "../agents/repository-configs.ts";
export {
  type ActiveAgentCard,
  activeAgentCard,
} from "../agents/session-agents-md.ts";
export * from "../agents/web-search.ts";
export * from "../agents/workspace-emergency-stop.ts";
export { endLaterWorkOfDeletedAgents } from "../surface/agent-later-work.ts";
export * from "../surface/agent-proactive.ts";
export * from "../surface/assistant-stores.ts";
export * from "../surface/publish-dms.ts";
export * from "../surface/publish-notices.ts";

/**
 * The agents, a deletion ending what each would do later on its own and
 * deleting its memory. `deletions` is left out only where no agent is deleted.
 */
export function createPostgresAgentStore(
  db: Database,
  deletions: DeletionRecords = "disabled",
): AgentStore {
  const store = createAgentStoreWith(db, {
    async lock(tx, agent) {
      // Before the sessions: whoever writes an agent's memory holds this first.
      await lockFolder(tx, agent.agentId);
      await agentLaterWork.lock(tx, agent);
    },
    end: async (tx, agent) => ({
      routineIds: await agentLaterWork.end(tx, agent),
      memoryFiles: await purgeAgentMemory(tx, deletions, agent),
    }),
  });
  return {
    ...store,
    async archive(input) {
      const result = await store.archive(input);
      if (result.outcome === "archived" && deletions !== "disabled") {
        // One the store does not take now is written by the reconciler.
        await storePendingRecords(db, deletions).catch(() => {});
      }
      return result;
    },
  };
}

/**
 * The change of an agent's managing team, with what each domain cuts and
 * stops for it.
 */
export const createPostgresManagingTeamStore = (db: Database) =>
  createManagingTeamStoreWith(db, {
    connections: { own: agentOwnConnections, cut: cutAgentOwnConnections },
    addresses: { own: agentOwnAddresses, cut: cutAgentAddresses },
    repositories: { own: agentOwnRepositories, cut: cutAgentRepositories },
    routines: {
      countOn: countRoutinesOn,
      countStopped: countRoutinesStoppedByTeam,
      lock: lockRoutinesOn,
      stop: stopRoutinesOfTeam,
    },
    requests: {
      count: countWaitingRequests,
      lock: lockWaitingSessions,
      cancel: (tx, input) =>
        cancelRequestsOfTeamChange(tx, input, continuationSources),
    },
    addressRequests: {
      count: countAddressRequests,
      async cancel(tx, by) {
        const cancelled = await cancelAddressRequests(tx, by);
        await enqueueAddressRequestsCancelledDms(tx, { ...by, cancelled });
        return cancelled;
      },
    },
  });

/**
 * The agents' budgets: a wait the budget held is judged again as soon as one
 * takes work.
 */
export const createPostgresAgentBudgetStore = (db: Database) =>
  createAgentBudgetStoreWith(db, { budgetOpen: recheckBudgetHeldWaits });
