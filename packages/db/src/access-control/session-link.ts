import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { storedRequester } from "./linked-slack-accounts.ts";
import { sessionShownTo } from "./session-shares.ts";

/**
 * Whether an admin of the session's agent is sure to be able to open it now,
 * for a message that names the session to those alone. What only Slack can say
 * is not asked here and counts as no: a private channel's members, and anyone
 * a linked account does not show to be the workspace's own member, whatever
 * their role.
 */
export async function surelyOpensSession(
  db: Database,
  input: {
    sessionId: string;
    workspaceId: string;
    agentId: string;
    /** One of the agent's admins: a live member who may use it. */
    userId: string;
  },
): Promise<boolean> {
  const notMember = await storedRequester(db, input.workspaceId, {
    kind: "user",
    id: input.userId,
  });
  if (notMember !== null) return false;
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, input.sessionId),
        eq(sessions.workspaceId, input.workspaceId),
        sessionShownTo(db, {
          userId: input.userId,
          apiKeyId: null,
          agentIds: [input.agentId],
          privateChannels: [],
        }),
      ),
    )
    .limit(1);
  return rows.length === 1;
}
