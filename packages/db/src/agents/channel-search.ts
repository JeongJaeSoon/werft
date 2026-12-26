import type { AgentChannelSearchStore } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import { lockManager } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents, workspaces } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockAgent } from "./agents.ts";

/** On unless an admin turned it off: a workspace that never chose has it. */
const workspaceChannelSearch = sql<boolean>`COALESCE(${workspaces.settings} -> 'channel_search', 'true'::jsonb) = 'true'::jsonb`;

/** Those of the agents that both their workspace and they themselves let search. */
export async function agentsWithChannelSearch(
  db: Database,
  agentIds: readonly string[],
): Promise<string[]> {
  if (agentIds.length === 0) return [];
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .innerJoin(workspaces, eq(workspaces.id, agents.workspaceId))
    .where(
      and(
        inArray(agents.id, [...agentIds]),
        eq(agents.channelSearchOff, false),
        workspaceChannelSearch,
      ),
    );
  return rows.map(({ id }) => id);
}

export function createPostgresAgentChannelSearchStore(
  db: Database,
): AgentChannelSearchStore {
  return {
    async read(workspaceId, agentId) {
      const [row] = await db
        .select({
          channel_search_off: agents.channelSearchOff,
          workspace_channel_search: workspaceChannelSearch,
        })
        .from(agents)
        .innerJoin(workspaces, eq(workspaces.id, agents.workspaceId))
        .where(
          and(
            eq(agents.id, agentId),
            eq(agents.workspaceId, workspaceId),
            notDeleted(agents),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    setOff({ workspaceId, agentId, actorUserId, off, principal }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const agent = await lockAgent(tx, workspaceId, agentId);
        if (!agent) return { outcome: "not_found" as const };
        const [before] = await tx
          .select({
            off: agents.channelSearchOff,
            workspace: workspaceChannelSearch,
          })
          .from(agents)
          .innerJoin(workspaces, eq(workspaces.id, agents.workspaceId))
          .where(eq(agents.id, agent.id));
        if (before === undefined) return { outcome: "not_found" as const };
        if (before.off === off) return { outcome: "saved" as const };
        if (!off && !before.workspace) {
          return { outcome: "workspace_off" as const };
        }
        await tx
          .update(agents)
          .set({ channelSearchOff: off })
          .where(eq(agents.id, agent.id));
        await writeSucceededReceipt(tx, principal, {
          operation: "set_agent_channel_search",
          resource: { kind: "agent", id: agent.id },
          workspaceId,
          result: {
            channel_search_off_before: before.off,
            channel_search_off_after: off,
          },
        });
        return { outcome: "saved" as const };
      });
    },
  };
}
