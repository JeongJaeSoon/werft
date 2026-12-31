import {
  AGENT_ROUTINE_DIGEST_DEFAULT,
  type AgentRoutineDigest,
} from "@werft-ai/contracts";
import { type AgentRoutineDigestStore, withChange } from "@werft-ai/platform";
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
        const after = withChange(before, input.change);
        if (after.time_zone === null) return { outcome: "no_time_zone" };
        // Each was checked against the other when both were sent.
        if (after.starts_at === after.ends_at) return { outcome: "no_hours" };
        const changed = (
          Object.keys(columns) as (keyof typeof columns)[]
        ).filter((key) => before[key] !== after[key]);
        if (changed.length === 0) return { outcome: "saved", digest: after };
        const only = (digest: AgentRoutineDigest) =>
          Object.fromEntries(changed.map((key) => [key, digest[key]]));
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
          result: { digest_before: only(before), digest_after: only(after) },
        });
        return { outcome: "saved", digest: after };
      });
    },
  };
}
