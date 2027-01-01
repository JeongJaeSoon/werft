import type { WorkerFence } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import { agentIdOfRelease, autoModeAllowRulesFor } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions } from "../schema.ts";
import { currentAttempt, fenceScope } from "./repository-commands.ts";

/**
 * What owners wrote for auto mode, as it is now, for the agent and workspace
 * of the session the worker runs. None for a worker whose attempt is over.
 */
export async function sessionAutoModeAllowRules(
  db: Database,
  fence: WorkerFence,
): Promise<string[]> {
  const [session] = await db
    .select({
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
    })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .where(
      and(eq(sessions.id, fence.sessionId), currentAttempt(fenceScope(fence))),
    );
  if (!session?.workspaceId || session.agentId === null) return [];
  return autoModeAllowRulesFor(db, {
    workspaceId: session.workspaceId,
    agentId: session.agentId,
  });
}
