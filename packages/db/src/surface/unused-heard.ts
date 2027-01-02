import { listsHidden } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import {
  agentUsable,
  liveMember,
  workspaceAdmin,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, sessions } from "../schema.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { partiesOf, readSessionAlone } from "./hiding-places.ts";

/**
 * Whether anybody hears that the session, long unused, is to be deleted: it
 * has a Slack thread to tell, or an active person has it in their list of
 * hidden conversations, where they call it off. An owner in no private channel
 * is taken to see none of it, as Slack is not asked here.
 */
export async function unusedHeard(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  if (await sessionNoticeThread(db, sessionId, "any")) return true;
  const [session] = await db
    .select({ workspaceId: sessions.workspaceId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const workspaceId = session?.workspaceId ?? null;
  if (workspaceId === null) return false;
  const owners = await db
    .select({ id: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        workspaceAdmin(db, workspaceId, memberships.userId),
        liveMember(db, workspaceId, memberships.userId),
      ),
    );
  for (const userId of [null, ...owners.map(({ id }) => id)]) {
    const uses =
      userId === null
        ? []
        : await db
            .select({ id: agents.id })
            .from(agents)
            .where(
              and(
                eq(agents.workspaceId, workspaceId),
                agentUsable(
                  db,
                  workspaceId,
                  { userId, keyAgentId: null },
                  agents.id,
                ),
              ),
            );
    const found = await readSessionAlone(db, workspaceId, sessionId, {
      userId,
      apiKeyId: null,
      agentIds: uses.map(({ id }) => id),
      privateChannels: [],
    });
    if (found === null) return false;
    const { between, seen } = found;
    const reader =
      userId ?? (between.kind === "personal" ? between.personUserId : null);
    if (reader === null) continue;
    const actor = {
      userId: reader,
      owner: userId !== null,
      primaryOwner: false,
      sees: seen,
    };
    if (listsHidden(partiesOf(found), actor, null)) return true;
  }
  return false;
}
