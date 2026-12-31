import { eq } from "drizzle-orm";
import { releaseOfAssistant } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";

/** Whether the session is a person's with the assistant. */
export async function isAssistantSession(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ found: releaseOfAssistant(sessions.agentReleaseId) })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row?.found === true;
}
