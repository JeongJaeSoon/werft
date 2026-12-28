import type { NewSessionShareScope } from "@werft-ai/contracts";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  memberships,
  sessionShares,
  sessions,
} from "../schema.ts";

/** Whether the session is one of the workspace's assistant. */
export async function ofAssistant(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(and(eq(sessions.id, sessionId), eq(agents.kind, "assistant")))
    .limit(1);
  return row !== undefined;
}

/**
 * The share a new session starts with, and its creator's choice for the
 * next one, in the transaction that makes the session. No row is the
 * workspace default.
 */
export async function writeStartShare(
  tx: Database,
  start: {
    sessionId: string;
    ownerId: string;
    actor: { workspaceId: string | null; userId: string | null } | undefined;
    scope: "private" | "private_channel" | undefined;
    remember: NewSessionShareScope | undefined;
  },
): Promise<void> {
  const { actor } = start;
  // The assistant's sessions are the person's alone, whatever was asked for.
  const scope = (await ofAssistant(tx, start.sessionId))
    ? "private"
    : start.scope;
  if (scope !== undefined) {
    if (!actor?.workspaceId) {
      throw new Error("a share scope needs the session's workspace");
    }
    await tx.insert(sessionShares).values({
      sessionId: start.sessionId,
      ownerId: start.ownerId,
      workspaceId: actor.workspaceId,
      scope,
    });
  }
  if (start.remember === undefined) return;
  if (!actor?.workspaceId || !actor.userId) {
    throw new Error("a remembered share scope needs the person's membership");
  }
  await tx
    .update(memberships)
    .set({ newSessionShareScope: start.remember })
    .where(
      and(
        eq(memberships.workspaceId, actor.workspaceId),
        eq(memberships.userId, actor.userId),
      ),
    );
}
