import { and, eq } from "drizzle-orm";
import { sessionShownTo, storedRequester } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";

/**
 * Whether a manager of the session's agent is sure to be able to open it now,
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
    /** One of the agent's managers: a live member who may use it. */
    userId: string;
    /**
     * Private conversations whose members Slack is asked about before the
     * message goes: who is no member of them is not sent it.
     */
    askedLater?: readonly string[];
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
          privateChannels: [...(input.askedLater ?? [])],
        }),
      ),
    )
    .limit(1);
  return rows.length === 1;
}
