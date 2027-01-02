import type { SessionId } from "@werft-ai/contracts";
import { mcpConnectionServes, soleReaderOf } from "@werft-ai/platform";
import { eq, getTableColumns, sql } from "drizzle-orm";
import { sessionToldTo } from "../access-control/index.ts";
import type { AnswersNotForAll } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";
import {
  askedAgainMcpTurn,
  type SessionPlaceParticipation,
  sessionAudiences,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

type Readers = Pick<
  SessionPlaceParticipation,
  "audiences" | "channelsAnsweredNow" | "readByMembersOnly"
>;

/** Whose accounts the session's calls went out with, the workspace's left out. */
async function accountsUsedIn(
  db: Database,
  sessionId: string,
): Promise<("user" | "agent")[]> {
  const rows = rowsOf<{ owner: "user" | "agent" }>(
    await db.execute(sql`
      SELECT DISTINCT r.result ->> 'connection_owner' AS owner
      FROM sessions s JOIN receipts r ON r.owner_id = s.owner_id
        AND r.operation = 'call_mcp' AND r.status = 'accepted'
        AND r.target_ref ->> 'session_id' = s.id::text
        AND r.created_at >= s.created_at
      WHERE s.id = ${sessionId}::uuid
        AND r.result ->> 'connection_owner' IN ('user', 'agent')`),
  );
  return rows.map(({ owner }) => owner);
}

/**
 * Whether someone who reads what the session answers now may not see what it
 * was made of: a call that went out with an account this place no longer
 * takes, or other work of the agent's that not all of them may be told of.
 * Judged as the work itself was, by who reads where it was handed on from, and
 * nobody known reads as somebody who may not.
 */
async function someMayNotSee(
  db: Database,
  readers: Readers,
  sessionId: string,
): Promise<boolean> {
  const one = async (id: string) => {
    const [row] = await db
      .select({
        session: getTableColumns(sessions),
        workspaceId: agents.workspaceId,
        agentId: agents.id,
        sequence: sql<number>`(SELECT max(t.sequence) FROM ${turns} t
          WHERE t.session_id = ${sessions.id})::integer`,
      })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(eq(sessions.id, id));
    return row;
  };
  const did = await one(sessionId);
  if (did === undefined) return true;
  const used = await accountsUsedIn(db, sessionId);
  if (used.length > 0) {
    const situation = await askedAgainMcpTurn(
      db,
      readers,
      did.session,
      did.sequence,
    ).situationOf(did);
    if (!used.every((owner) => mcpConnectionServes(owner, situation))) {
      return true;
    }
  }
  const told = sql`FROM agent_work_reads w
    WHERE w.session_id = ${sessionId}::uuid`;
  const [read] = rowsOf(await db.execute(sql`SELECT 1 ${told} LIMIT 1`));
  if (read === undefined) return false;
  const from = did.session.handedFromSessionId;
  const at = from === null ? undefined : await one(from);
  if (at === undefined) return true;
  const { audiences } = await sessionAudiences(db, at.session, at, readers);
  // One who reads alone was shown that work by their own doors.
  const several = audiences.filter(
    (audience) => soleReaderOf(audience) === null,
  );
  if (several.length === 0) return false;
  const [untold] = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM ${sessions}
      WHERE ${sessions.id} IN (SELECT w.work_id ${told})
        AND ${sessionToldTo(db, did, several, [])} IS NOT TRUE
      LIMIT 1`),
  );
  return untold !== undefined;
}

/** `AnswersNotForAll`, by the Slack channels `readers` knows the members of. */
export const answersNotForAllTo =
  (readers: Readers): AnswersNotForAll =>
  async (db, sessionIds) => {
    const kept = new Set<SessionId>();
    for (const id of new Set(sessionIds)) {
      if (await someMayNotSee(db, readers, id)) kept.add(id);
    }
    return kept;
  };
