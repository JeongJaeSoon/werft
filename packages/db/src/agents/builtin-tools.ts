import {
  type BuiltinToolGroup,
  builtinToolPermissionsOf,
} from "@werft-ai/contracts";
import type { AgentBuiltinToolsStore } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockAgentToChange } from "./agents.ts";

export function createPostgresAgentBuiltinToolsStore(
  db: Database,
): AgentBuiltinToolsStore {
  return {
    async read(workspaceId, agentId) {
      const [row] = await db
        .select({ kept: agents.builtinTools })
        .from(agents)
        .where(
          and(
            eq(agents.id, agentId),
            eq(agents.workspaceId, workspaceId),
            notDeleted(agents),
          ),
        )
        .limit(1);
      return row ? builtinToolPermissionsOf(row.kept) : null;
    },

    put(input) {
      return db.transaction(async (tx) => {
        const locked = await lockAgentToChange(tx, input, input.agentId);
        if ("outcome" in locked) return locked;
        const { id } = locked.agent;
        const [row] = await tx
          .select({ kept: agents.builtinTools })
          .from(agents)
          .where(eq(agents.id, id));
        const before = builtinToolPermissionsOf(row?.kept);
        const { permissions, expected_permissions: expected } = input.change;
        const named = Object.keys(permissions) as BuiltinToolGroup[];
        if (named.some((group) => before[group] !== expected[group])) {
          return { outcome: "stale" as const };
        }
        const after = { ...before, ...permissions };
        const changed = named.filter((group) => before[group] !== after[group]);
        if (changed.length === 0) {
          return { outcome: "saved" as const, receiptId: null };
        }
        await tx
          .update(agents)
          .set({
            builtinTools: Object.fromEntries(
              Object.entries(after).filter(([, value]) => value !== "allow"),
            ),
          })
          .where(eq(agents.id, id));
        const of = (values: typeof after) =>
          Object.fromEntries(changed.map((group) => [group, values[group]]));
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_builtin_tools",
          resource: { kind: "agent", id },
          workspaceId: input.workspaceId,
          result: { before: of(before), after: of(after) },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },
  };
}
