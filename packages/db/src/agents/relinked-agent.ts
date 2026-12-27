import { and, eq, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentIdentities, agents } from "../schema.ts";

/**
 * An agent back in Slack starts with its own account off everywhere: its
 * channels' switches went with the bindings, and this is what new ones
 * follow. Whether that turned it off. The caller holds the agent's row.
 */
export async function turnOffAccountIfRelinked(
  tx: Database,
  agentId: string,
): Promise<boolean> {
  const turnedOff = await tx
    .update(agents)
    .set({ agentAccountPublicChannels: false, updatedAt: DB_NOW })
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.agentAccountPublicChannels, true),
        sql`EXISTS (SELECT 1 FROM ${agentIdentities}
          WHERE ${agentIdentities.agentId} = ${agentId}::uuid
            AND ${agentIdentities.status} = 'revoked')`,
      ),
    )
    .returning({ id: agents.id });
  return turnedOff.length > 0;
}
