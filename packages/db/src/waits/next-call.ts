import { type SQL, sql } from "drizzle-orm";
import { providerRefusalsOf } from "../limits/index.ts";
import { sessionAlias, sessionCallTarget } from "../sessions/index.ts";

/**
 * Whether the provider refuses what the next turn of the session `sessionId`
 * names would call: the connection and model of its agent's active release,
 * which a turn's start moves the session to (followActiveRelease), or its
 * own where it holds them.
 */
export function nextCallRefused(sessionId: SQL): SQL<boolean> {
  const own = sessionCallTarget(sessionAlias("s"));
  return sql<boolean>`EXISTS (
    SELECT 1 FROM sessions s
    LEFT JOIN agent_releases held ON held.id = s.agent_release_id
    LEFT JOIN agents a ON a.id = held.agent_id
    LEFT JOIN agent_releases next ON next.id = a.active_release_id
      AND NOT s.preview AND s.release_unapplied_id IS DISTINCT FROM next.id
    WHERE s.id = ${sessionId} AND EXISTS (${providerRefusalsOf(
      sql`coalesce(next.connection_id, ${own.connection})`,
      sql`CASE WHEN s.model = held.spec_source ->> 'model'
        THEN coalesce(next.spec_source ->> 'model', ${own.model})
        ELSE ${own.model} END`,
    )}))`;
}
