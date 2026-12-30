import {
  AGENT_ROUTINE_DIGEST_DEFAULT,
  type AgentRoutineDigest,
} from "@werft-ai/contracts";
import type { AgentRoutineDigestStore } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { lockAgentToChange } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { agentRoutineDigests } from "./schema.ts";

const columns = {
  enabled: agentRoutineDigests.enabled,
  starts_at: agentRoutineDigests.startsAt,
  ends_at: agentRoutineDigests.endsAt,
  time_zone: agentRoutineDigests.timeZone,
};

export function createPostgresAgentRoutineDigestStore(
  db: Database,
): AgentRoutineDigestStore {
  return {
    async read(workspaceId, agentId) {
      const [row] = await db
        .select({ digest: columns })
        .from(agents)
        .leftJoin(
          agentRoutineDigests,
          eq(agentRoutineDigests.agentId, agents.id),
        )
        .where(
          and(
            eq(agents.id, agentId),
            eq(agents.workspaceId, workspaceId),
            notDeleted(agents),
          ),
        );
      return row === undefined
        ? null
        : (row.digest ?? AGENT_ROUTINE_DIGEST_DEFAULT);
    },

    set(input) {
      return db.transaction(async (tx) => {
        const locked = await lockAgentToChange(tx, input, input.agentId);
        if ("outcome" in locked) return locked;
        const agentId = locked.agent.id;
        const [row] = await tx
          .select(columns)
          .from(agentRoutineDigests)
          .where(eq(agentRoutineDigests.agentId, agentId));
        const before: AgentRoutineDigest = row ?? AGENT_ROUTINE_DIGEST_DEFAULT;
        const after = input.digest;
        const keys = Object.keys(columns) as (keyof typeof columns)[];
        if (keys.every((key) => before[key] === after[key])) {
          return { outcome: "saved" as const };
        }
        const values = {
          enabled: after.enabled,
          startsAt: after.starts_at,
          endsAt: after.ends_at,
          timeZone: after.time_zone,
          handledAt: sql`now()`,
        };
        await tx
          .insert(agentRoutineDigests)
          .values({ agentId, workspaceId: input.workspaceId, ...values })
          .onConflictDoUpdate({
            target: agentRoutineDigests.agentId,
            set: values,
          });
        await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_routine_digest",
          resource: { kind: "agent", id: agentId },
          workspaceId: input.workspaceId,
          result: { digest_before: before, digest_after: after },
        });
        return { outcome: "saved" as const };
      });
    },
  };
}
