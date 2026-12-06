import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";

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
