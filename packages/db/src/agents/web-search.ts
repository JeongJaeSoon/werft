import type { AgentWebSearchStore } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { lockManager } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents, workspaces } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockAgent } from "./agents.ts";

export function createPostgresAgentWebSearchStore(
  db: Database,
): AgentWebSearchStore {
  return {
    async read(workspaceId, agentId) {
      const [row] = await db
        .select({
          web_search_off: agents.webSearchOff,
          workspace_web_search: sql<boolean>`coalesce(${workspaces.settings} -> 'web_search' = 'true'::jsonb, false)`,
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

    setOff(input) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, input.workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const agent = await lockAgent(tx, input.workspaceId, input.agentId);
        if (!agent) return { outcome: "not_found" as const };
        const [before] = await tx
          .select({ off: agents.webSearchOff })
          .from(agents)
          .where(eq(agents.id, agent.id));
        if (before?.off === input.off) {
          return { outcome: "saved" as const, receiptId: null };
        }
        await tx
          .update(agents)
          .set({ webSearchOff: input.off })
          .where(eq(agents.id, agent.id));
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_web_search",
          resource: { kind: "agent", id: agent.id },
          workspaceId: input.workspaceId,
          result: {
            web_search_off_before: before?.off ?? false,
            web_search_off_after: input.off,
          },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },
  };
}
