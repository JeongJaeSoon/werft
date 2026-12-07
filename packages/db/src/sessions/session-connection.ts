import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import type { SessionAlias } from "./session-fragments.ts";

/**
 * The connection and model `session`'s calls go through, in a statement that
 * joined its row.
 */
export const sessionCallTarget = (session: SessionAlias) => ({
  connection: sql`${session}.runtime_spec -> 'connection' ->> 'id'`,
  model: sql`${session}.model`,
});

/**
 * The provider connection a session's calls go through, as its spec names
 * it; null for no such session or a spec that names none.
 */
export async function sessionConnectionId(
  db: Database,
  sessionId: string,
): Promise<string | null> {
  const [row] = await db
    .select({
      connectionId: sql<
        string | null
      >`${sessions.runtimeSpec} -> 'connection' ->> 'id'`,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row?.connectionId ?? null;
}
