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
    ownerId: string;
    actor: { workspaceId: string | null; userId: string | null } | undefined;
    /** Another agent opened it for its person. */
    handed: boolean;
    input: {
      agentReleaseId?: string;
      shareScope?: "private" | "private_channel";
      rememberShareScope?: NewSessionShareScope;
    };
  },
): Promise<void> {
  const { actor } = start;
  const { agentReleaseId, rememberShareScope, shareScope } = start.input;
  // The assistant's sessions are the person's alone, whatever was asked for.
  const ofAssistant =
    agentReleaseId !== undefined &&
    (await isAssistantRelease(tx, agentReleaseId));
  const scope = ofAssistant || start.handed ? "private" : shareScope;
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
  if (rememberShareScope === undefined) return;
  if (!actor?.workspaceId || !actor.userId) {
    throw new Error("a remembered share scope needs the person's membership");
  }
  await tx
    .update(memberships)
    .set({ newSessionShareScope: rememberShareScope })
    .where(
      and(
        eq(memberships.workspaceId, actor.workspaceId),
        eq(memberships.userId, actor.userId),
      ),
    );
}
