import { ASSISTANT_NAMES, DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { UUID } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, users, workspaces } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { agentDeleted } from "./agent-deletion.ts";

/** What the `/v1/agents/{id}` routes ask of an id before anything else. */
export const agentDoorOf = (db: Database) => ({
  deleted: (workspaceId: string, agentId: string) =>
    agentDeleted(db, workspaceId, agentId),
  assistant: (workspaceId: string, agentId: string) =>
    isAssistant(db, workspaceId, agentId),
});

/**
 * SQL: the agent `agentId` names, none included, is not the assistant. What
 * its sessions reached is the person's own, so no list for others counts it.
 */
export const notOfAssistant = (agentId: SQL | PgColumn): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${agents} own WHERE own.id = ${agentId} AND own.kind = 'assistant')`;

/** SQL: the agent a release belongs to, for a release id column or value, is the assistant. */
export const releaseOfAssistant = (releaseId: SQL | PgColumn) =>
  sql<boolean>`EXISTS (SELECT 1 FROM ${agentReleases} r JOIN ${agents} own ON own.id = r.agent_id WHERE r.id = ${releaseId} AND own.kind = 'assistant')`;

/** Whether a session on this release is a person's with the assistant. */
export async function isAssistantRelease(
  db: Database,
  releaseId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: agentReleases.id })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(and(eq(agentReleases.id, releaseId), eq(agents.kind, "assistant")))
    .limit(1);
  return row !== undefined;
}

/**
 * Names each workspace's assistant in its primary owner's language, which may
 * have changed, or its owner, since it was named. Answers how many it named.
 */
export async function nameAssistants(db: Database): Promise<number> {
  const named = await db.execute(sql`
    WITH owned AS (
      SELECT a.id, ${JSON.stringify(ASSISTANT_NAMES)}::jsonb
        ->> coalesce(u.locale, ${DEFAULT_USER_LOCALE}) AS name
      FROM ${agents} a
      JOIN ${workspaces} w ON w.id = a.workspace_id
      LEFT JOIN ${users} u ON u.id = w.primary_owner_user_id
      WHERE a.kind = 'assistant' AND a.deleted_at IS NULL
    )
    UPDATE ${agents} a SET name = owned.name, updated_at = ${DB_NOW}
    FROM owned WHERE a.id = owned.id AND a.name <> owned.name
    RETURNING a.id`);
  return rowsOf(named).length;
}

/** Which of these agents are assistants, deleted or not. */
export async function assistantsAmong(
  db: Database,
  agentIds: readonly string[],
): Promise<string[]> {
  if (agentIds.length === 0) return [];
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(inArray(agents.id, [...agentIds]), eq(agents.kind, "assistant")),
    );
  return rows.map(({ id }) => id);
}

/** Whether this id is the workspace's assistant, deleted or not. */
export async function isAssistant(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  if (!UUID.test(agentId) || !UUID.test(workspaceId)) return false;
  const [row] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId.toLowerCase()),
        eq(agents.workspaceId, workspaceId),
        eq(agents.kind, "assistant"),
      ),
    )
    .limit(1);
  return row !== undefined;
}
