import type { AgentPublicWebReadStore } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { lockManager } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents, workspaces } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockAgent } from "./agents.ts";

export function createPostgresAgentPublicWebReadStore(
  db: Database,
): AgentPublicWebReadStore {
  return {
    async read(workspaceId, agentId) {
      const [row] = await db
        .select({
          public_web_read: agents.publicWebRead,
          workspace_public_web_read: sql<boolean>`coalesce(${workspaces.settings} -> 'public_web_read' = 'true'::jsonb, false)`,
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

    set(input) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, input.workspaceId, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const agent = await lockAgent(tx, input.workspaceId, input.agentId);
        if (!agent) return { outcome: "not_found" as const };
        const [before] = await tx
          .select({ enabled: agents.publicWebRead })
          .from(agents)
          .where(eq(agents.id, agent.id));
        if (before?.enabled === input.enabled) {
          return { outcome: "saved" as const, receiptId: null };
        }
        await tx
          .update(agents)
          .set({ publicWebRead: input.enabled })
          .where(eq(agents.id, agent.id));
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_public_web_read",
          resource: { kind: "agent", id: agent.id },
          workspaceId: input.workspaceId,
          result: {
            public_web_read_before: before?.enabled ?? false,
            public_web_read_after: input.enabled,
          },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },
  };
}
