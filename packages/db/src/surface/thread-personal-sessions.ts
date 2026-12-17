import {
  parseAgentId,
  parseSessionId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import type { ThreadPersonalSessionStore } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { threadPersonalSessions as rows } from "../schema.ts";

/** Personal sessions attached to Slack threads; pass a transaction to share it. */
export function createPostgresThreadPersonalSessionStore(
  db: Database,
): ThreadPersonalSessionStore {
  return {
    async attach(input) {
      await db
        .insert(rows)
        .values({
          sessionId: input.sessionId,
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          installationId: input.installationId,
          channelId: input.channelId,
          threadTs: input.threadTs,
          requesterUserId: input.requesterUserId,
          postMode: input.postMode,
        })
        .onConflictDoNothing();
      const [row] = await db
        .select({ sessionId: rows.sessionId })
        .from(rows)
        .where(
          and(
            eq(rows.installationId, input.installationId),
            eq(rows.channelId, input.channelId),
            eq(rows.threadTs, input.threadTs),
            eq(rows.requesterUserId, input.requesterUserId),
          ),
        )
        .limit(1);
      return row === undefined ? null : parseSessionId(row.sessionId);
    },

    async forSession(sessionId) {
      const [row] = await db
        .select()
        .from(rows)
        .where(eq(rows.sessionId, sessionId))
        .limit(1);
      if (row === undefined) return null;
      return {
        sessionId: parseSessionId(row.sessionId),
        workspaceId: parseWorkspaceId(row.workspaceId),
        agentId: parseAgentId(row.agentId),
        installationId: row.installationId,
        channelId: row.channelId,
        threadTs: row.threadTs,
        requesterUserId: parseUserId(row.requesterUserId),
        postMode: row.postMode,
      };
    },

    async stricten(sessionId) {
      const changed = await db
        .update(rows)
        .set({ postMode: "review" })
        .where(eq(rows.sessionId, sessionId))
        .returning({ sessionId: rows.sessionId });
      return changed.length === 1;
    },
  };
}
