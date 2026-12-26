import {
  marksAgents,
  quotedAgent,
  type ReadBy,
  withAgentsTold,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { agentsNamedInSessions } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Names the agents that `texts` of the session's inputs mark, as they are
 * called now: those whose words the session was given, and of them only the
 * ones the reader is told of. Without `readBy` it is the engine, or an audit
 * read, whose reader is told of every agent.
 */
export async function agentsNamedIn(
  db: Database,
  sessionId: string,
  texts: readonly string[],
  readBy?: ReadBy,
): Promise<(text: string) => string> {
  if (!texts.some(marksAgents)) return (text) => text;
  // An id that only stands in what somebody wrote names no agent.
  const names = new Map(
    rowsOf<{ id: string; name: string }>(
      await db.execute(sql`
        SELECT a.id, a.name FROM agents a WHERE a.id IN (
          SELECT (v.passed ->> 'agent_id')::uuid FROM turns t
          CROSS JOIN LATERAL jsonb_array_elements(CASE
            WHEN jsonb_typeof(t.requester_auth -> 'via') = 'array'
            THEN t.requester_auth -> 'via' ELSE '[]'::jsonb END) AS v(passed)
          WHERE t.session_id = ${sessionId}::uuid)`),
    ).map(({ id, name }) => [id, quotedAgent(name)]),
  );
  if (readBy !== undefined) {
    const told = await agentsNamedInSessions(db, await readBy(), [
      ...names.keys(),
    ]);
    for (const id of names.keys()) if (!told.has(id)) names.delete(id);
  }
  return (text) => withAgentsTold(text, (id) => names.get(id));
}
