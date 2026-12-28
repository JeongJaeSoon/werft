import type { NewSessionShareScope } from "@werft-ai/contracts";
import { and, eq } from "drizzle-orm";
import { isAssistantRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { memberships, sessionShares } from "../schema.ts";

/**
 * The share a new session starts with, and its creator's choice for the
 * next one, in the transaction that makes the session. No row is the
 * workspace default.
 */
export async function writeStartShare(
  tx: Database,
  start: {
    sessionId: string;
    agentReleaseId: string | undefined;
    ownerId: string;
    actor: { workspaceId: string | null; userId: string | null } | undefined;
    scope: "private" | "private_channel" | undefined;
    remember: NewSessionShareScope | undefined;
  },
): Promise<void> {
  const { actor } = start;
  // The assistant's sessions are the person's alone, whatever was asked for.
  const ofAssistant =
    start.agentReleaseId !== undefined &&
    (await isAssistantRelease(tx, start.agentReleaseId));
  const scope = ofAssistant ? "private" : start.scope;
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
