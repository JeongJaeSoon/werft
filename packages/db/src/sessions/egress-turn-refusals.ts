import type { SessionViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  addressAskerTold,
  agentUsable,
  createPostgresSessionShareStore,
  managesAgent,
  sessionShownTo,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { type TurnRef, turnsAskedByEach } from "./attempt-requesters.ts";
import { refusalRows } from "./egress-denials.ts";

type AgentAddress = {
  workspaceId: string;
  agentId: string;
  address: { host: string; port: number };
};

type RefusedTurn = TurnRef & { ownerId: string };

/**
 * The turns the agent was refused the address in, the latest first, of the
 * sessions where a turn names one of the people.
 */
const refusedTurnsOf = async (
  db: Database,
  of: AgentAddress,
  userIds: readonly string[],
  which: SQL = sql`true`,
): Promise<RefusedTurn[]> =>
  rowsOf<{ session_id: string; owner_id: string; sequence: number | string }>(
    await db.execute(sql`
      SELECT r.session_id, ${sessions.ownerId} AS owner_id, t.sequence
      FROM (${refusalRows(of)}) r
      JOIN turns t ON t.id = r.turn_id
      JOIN ${sessions} ON ${sessions.id} = r.session_id
      -- Only where a turn names them, the refused one or one it answers to.
      WHERE EXISTS (SELECT 1 FROM turns own
          CROSS JOIN unnest(${sql.param(userIds)}::text[]) AS who (id)
          WHERE own.session_id = r.session_id
            AND (own.requester_id = who.id
              OR strpos(own.requester_auth::text, who.id) > 0))
        AND ${which}
      GROUP BY r.session_id, ${sessions.ownerId}, t.sequence
      ORDER BY max(r.last_at) DESC`),
  ).map((row) => ({
    sessionId: row.session_id,
    ownerId: row.owner_id,
    sequence: Number(row.sequence),
  }));

/** Which of the people may be told of the agent's addresses, and who manages it. */
const standingOf = async (
  db: Database,
  { workspaceId, agentId }: Pick<AgentAddress, "workspaceId" | "agentId">,
  userIds: readonly string[],
) => {
  const who = {
    workspaceId: sql`${workspaceId}::uuid`,
    userId: sql`who.id`,
    agentId: sql`${agentId}::uuid`,
  };
  return rowsOf<{ id: string; manages: boolean }>(
    await db.execute(sql`
      SELECT who.id, ${managesAgent(db, who)} AS manages
      FROM unnest(${sql.param(userIds)}::uuid[]) AS who (id)
      WHERE ${addressAskerTold(db, who)}`),
  );
};

/**
 * The session, of those `viewer` may view or the one named, where the agent
 * was refused the address in a turn that ran the person's own request, the
 * latest first. Null for none, and for anyone who is no member of the
 * workspace or is not told of the agent.
 */
export async function refusedTurnAskedBy(
  db: Database,
  of: AgentAddress & { userId: string } & (
      | { viewer: SessionViewer }
      | { sessionId: string }
    ),
): Promise<string | null> {
  const userId = of.userId.toLowerCase();
  if ((await standingOf(db, of, [userId])).length === 0) return null;
  const refused = await refusedTurnsOf(
    db,
    of,
    [userId],
    "viewer" in of
      ? sessionShownTo(db, of.viewer)
      : sql`r.session_id = ${of.sessionId}::uuid`,
  );
  const theirs = await turnsAskedByEach(db, refused, [userId]);
  return theirs.get(userId)?.[0]?.sessionId ?? null;
}

/** The session someone asked for an address from, as they see it now. */
export type AskedIn = {
  sessionId: string;
  /** The private channels they have to be in to see it; Slack is not asked. */
  memberOf: { agentId: string; channelId: string }[];
};

/**
 * Those of the people an ask for the address may stand as, and who may be told
 * what became of it: a member now, told of the agent, who manages it (null) or
 * still sees a session where a turn of theirs was refused the address.
 */
export async function addressAskersNow(
  db: Database,
  of: AgentAddress,
  userIds: readonly string[],
): Promise<Map<string, AskedIn | null>> {
  const now = new Map<string, AskedIn | null>();
  if (userIds.length === 0) return now;
  const others: string[] = [];
  for (const { id, manages } of await standingOf(db, of, userIds)) {
    if (manages) now.set(id, null);
    else others.push(id);
  }
  if (others.length === 0) return now;
  const theirs = await turnsAskedByEach(
    db,
    await refusedTurnsOf(db, of, others),
    others,
  );
  for (const [userId, asked] of theirs) {
    const seen = await firstSeenBy(db, of, userId, asked);
    if (seen !== null) now.set(userId, seen);
  }
  return now;
}

/** The first of the sessions the person sees, one of no private channel first. */
async function firstSeenBy(
  db: Database,
  { workspaceId, agentId }: AgentAddress,
  userId: string,
  asked: readonly RefusedTurn[],
): Promise<AskedIn | null> {
  const places = new Map(asked.map((turn) => [turn.sessionId, turn.ownerId]));
  if (places.size === 0) return null;
  const [use] = rowsOf<{ usable: boolean }>(
    await db.execute(
      sql`SELECT ${agentUsable(db, workspaceId, { userId, keyAgentId: null }, sql`${agentId}::uuid`)} AS usable`,
    ),
  );
  const shown = async (ids: string[], privateChannels: string[]) => {
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT ${sessions.id} AS id FROM ${sessions}
        WHERE ${sessions.id} = ANY(${sql.param(ids)}::uuid[])
          AND ${sessionShownTo(db, {
            userId,
            apiKeyId: null,
            agentIds: use?.usable ? [agentId] : [],
            privateChannels,
          })}`),
    );
    return new Set(rows.map(({ id }) => id));
  };
  const ids = [...places.keys()];
  const open = await shown(ids, []);
  const plain = ids.find((id) => open.has(id));
  if (plain !== undefined) return { sessionId: plain, memberOf: [] };
  const shares = createPostgresSessionShareStore(db);
  for (const [sessionId, ownerId] of places) {
    const channels = await shares.privateChannels(ownerId, sessionId);
    if (channels.length === 0) continue;
    const inThem = channels.map(({ conversationId }) => conversationId);
    if ((await shown([sessionId], inThem)).has(sessionId)) {
      return {
        sessionId,
        memberOf: channels.map(({ agentId: of, channelId }) => ({
          agentId: of,
          channelId,
        })),
      };
    }
  }
  return null;
}
