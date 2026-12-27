import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents } from "../schema.ts";

/** An agent's name as it is now; null when there is no such agent. */
export async function agentNameOf(
  db: Database,
  agentId: string,
): Promise<string | null> {
  const [agent] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(eq(agents.id, agentId));
  return agent?.name ?? null;
}

/** The agent a release belongs to, for a release id column or value. */
export const agentIdOfRelease = (releaseId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT r.agent_id FROM ${agentReleases} r WHERE r.id = ${releaseId})`;

/** The name of the agent a release belongs to, for a release id column or value. */
export const agentNameOfRelease = (releaseId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT a.name FROM ${agents} a JOIN ${agentReleases} r ON r.agent_id = a.id WHERE r.id = ${releaseId})`;

/** The status of the agent a release belongs to: active, paused or archived. */
export const agentStatusOfRelease = (releaseId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT a.status FROM ${agents} a JOIN ${agentReleases} r ON r.agent_id = a.id WHERE r.id = ${releaseId})`;

/**
 * The switch on the public package registries of the agent a release belongs
 * to. A deleted or inactive agent reads as off: its switch can no longer be
 * turned off, and its running sessions would otherwise keep fetching. A
 * deleted agent is archived (agents_deleted_check), so status covers it.
 */
export const packagesEnabledOfRelease = (releaseId: SQL | unknown) =>
  sql<
    boolean | null
  >`(SELECT a.packages_enabled AND a.status = 'active' FROM ${agents} a JOIN ${agentReleases} r ON r.agent_id = a.id WHERE r.id = ${releaseId})`;
