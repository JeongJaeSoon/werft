import { listsHidden } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  agentUsable,
  liveMember,
  workspaceAdmin,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { partiesOf, readSessionAlone } from "./hiding-places.ts";

// The checks of a person read `memberships` themselves, by its own name.
const member = alias(memberships, "hearing_member");

/** Whether the line telling of the deletion it is booked for went nowhere. */
async function untold(db: Database, sessionId: string): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM session_cleanups c
      WHERE c.session_id = ${sessionId}::uuid AND c.state = 'deleted'
        AND c.slack_notice = 'failed'`),
  );
  return rows.length > 0;
}

/**
 * Whether anybody hears that the session, long unused, is to be deleted: it
 * has a Slack thread to tell, or an active person has it in their list of
 * hidden conversations, where they call it off. The thread of a one-to-one
 * conversation is its person's alone, so there the list tells, as it does once
 * the line is known not to have gone. An owner in no private channel is taken
 * to see none of it, as Slack is not asked here.
 */
export async function unusedHeard(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const thread = await sessionNoticeThread(db, sessionId, "any");
  if (
    thread &&
    !thread.channelId.startsWith("D") &&
    !(await untold(db, sessionId))
  ) {
    return true;
  }
  const [session] = await db
    .select({ workspaceId: sessions.workspaceId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const workspaceId = session?.workspaceId ?? null;
  if (workspaceId === null) return false;
  const owners = await db
    .select({ id: member.userId })
    .from(member)
    .where(
      and(
        eq(member.workspaceId, workspaceId),
        workspaceAdmin(db, workspaceId, member.userId),
        liveMember(db, workspaceId, member.userId),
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
