import {
  WORKSPACE_MANAGER_ROLES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  ApprovalPlace,
  ApproverCandidate,
  PrivateChannelPlace,
  RequestPlace,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { parseTurnSequence, UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  apiKeys,
  conversations,
  memberships,
  pendingRequests,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { administers } from "./administers.ts";
import { behindPrivateChannel } from "./private-channel-door.ts";

// More than any workspace's owners, admins and one agent's admins together;
// past it a request is never refused for want of someone to answer.
const APPROVER_CANDIDATES_MAX = 500;

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

type PlaceRow = {
  ownerId: string;
  sessionId: string;
  workspaceId: string | null;
  channel: string | null;
  creatorUserId: string | null;
  creatorApiKeyId: string | null;
  creatorKeyCreator: string | null;
  conversationKind: string | null;
  behind: boolean;
  agentId: string | null;
  turnKind: string | null;
  turnRequester: string | null;
  turnKeyCreator: string | null;
  rootKeyCreator: string | null;
  turnActor: string | null;
  turnAuth: unknown;
};

/**
 * The place a session's requests are asked in. A DM is its person's alone;
 * a channel no binding calls public is private. A Slack session with no
 * conversation is held to its requester, like a DM.
 */
export function approvalPlaceOf(row: {
  conversationKind: string | null;
  behind: boolean;
  channel: string | null;
  creatorApiKeyId: string | null;
}): ApprovalPlace {
  if (row.conversationKind === "dm") return "dm";
  if (row.behind) return "private_channel";
  if (row.conversationKind === "channel") return "public_channel";
  switch (row.channel) {
    case "web":
      return "console";
    case "api":
      return "api";
    case "slack":
      return "dm";
    default:
      return row.creatorApiKeyId === null ? "console" : "api";
  }
}

/**
 * The person of the turn that asked: its requester (that turn's root for a
 * push follow-up), or the creator of the key that asked. A turn a bot or the
 * platform asked for has no requester. Only a turn from before requesters
 * were kept falls back to its actor, then to whoever started the session.
 */
export function requesterOfPlace(row: {
  turnKind: string | null;
  turnRequester: string | null;
  turnKeyCreator: string | null;
  /** The creator of the key a push follow-up's root turn was asked with. */
  rootKeyCreator?: string | null;
  turnAuth: unknown;
  turnActor?: string | null;
  creatorUserId: string | null;
  creatorKeyCreator: string | null;
}): string | null {
  const auth = objectOf(row.turnAuth);
  const root = auth?.method === "push_decision" ? objectOf(auth.root) : null;
  const [kind, id] =
    root !== null
      ? [root.requester_kind, root.requester_id]
      : [row.turnKind, row.turnRequester];
  if (kind === "user") return typeof id === "string" ? id : null;
  if (kind === "api_key") {
    return (root === null ? row.turnKeyCreator : row.rootKeyCreator) ?? null;
  }
  if (kind !== null && kind !== undefined) return null;
  return row.turnActor ?? row.creatorUserId ?? row.creatorKeyCreator;
}

/**
 * Whether an allow kept for the session, given on the request `granted` was
 * asked in, covers a call of the turn asked at `asked`: only a turn of the
 * same place and requester, whose approvers are the ones the allow was
 * judged against. Another person's turn asks again.
 */
export function sessionAllowCovers(
  granted: RequestPlace | null,
  asked: RequestPlace | null,
): boolean {
  if (granted === null || asked === null) return false;
  if (granted.workspaceId === null) return true;
  return (
    granted.place === asked.place &&
    granted.requesterUserId !== null &&
    asked.requesterUserId !== null &&
    granted.requesterUserId.toLowerCase() ===
      asked.requesterUserId.toLowerCase()
  );
}

const sessionKey = alias(apiKeys, "session_key");
const turnKey = alias(apiKeys, "turn_key");
const rootKey = alias(apiKeys, "root_key");

function placeRows(db: Database, where: SQL) {
  return db
    .select({
      ownerId: sessions.ownerId,
      sessionId: sessions.id,
      workspaceId: sessions.workspaceId,
      // Where this turn was asked; older turns kept none.
      channel: sql<
        string | null
      >`coalesce(${turns.channel}, ${sessions.channel})`,
      creatorUserId: sessions.createdByUserId,
      creatorApiKeyId: sessions.createdByApiKeyId,
      creatorKeyCreator: sessionKey.createdByUserId,
      conversationKind: conversations.kind,
      behind: sql<boolean>`${behindPrivateChannel}`,
      agentId: agentReleases.agentId,
      turnKind: turns.requesterKind,
      turnRequester: turns.requesterId,
      turnKeyCreator: turnKey.createdByUserId,
      rootKeyCreator: rootKey.createdByUserId,
      turnAuth: turns.requesterAuth,
      turnActor: turns.actorId,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(sessionKey, eq(sessionKey.id, sessions.createdByApiKeyId))
    .leftJoin(
      turnKey,
      and(
        eq(turns.requesterKind, "api_key"),
        eq(sql`${turnKey.id}::text`, turns.requesterId),
      ),
    )
    .leftJoin(
      rootKey,
      sql`${turns.requesterAuth}->>'method' = 'push_decision'
        AND ${turns.requesterAuth}->'root'->>'requester_kind' = 'api_key'
        AND ${rootKey.id}::text = ${turns.requesterAuth}->'root'->>'requester_id'`,
    )
    .leftJoin(
      conversations,
      eq(conversations.id, sessions.parentConversationId),
    )
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(where)
    .limit(1);
}

async function placeOf(
  row: PlaceRow | undefined,
  channels: (
    ownerId: string,
    sessionId: string,
  ) => Promise<PrivateChannelPlace[]>,
): Promise<RequestPlace | null> {
  if (row === undefined) return null;
  const place = approvalPlaceOf(row);
  return {
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    place,
    requesterUserId: requesterOfPlace(row),
    channels:
      place === "private_channel"
        ? await channels(row.ownerId, row.sessionId)
        : [],
  };
}

/** SessionShareStore.requestPlace. */
export async function requestPlace(
  db: Database,
  channels: (
    ownerId: string,
    sessionId: string,
  ) => Promise<PrivateChannelPlace[]>,
  ownerId: string,
  sessionId: string,
  requestId: string,
): Promise<RequestPlace | null> {
  if (!UUID.test(sessionId)) return null;
  const [row] = await placeRows(
    db,
    and(
      eq(sessions.ownerId, ownerId),
      eq(sessions.id, sessionId.toLowerCase()),
      sql`${turns.id} = (SELECT ${pendingRequests.turnId} FROM ${pendingRequests} WHERE ${pendingRequests.requestId} = ${requestId} AND ${pendingRequests.sessionId} = ${sessionId.toLowerCase()})`,
    ) as SQL,
  );
  return placeOf(row, channels);
}

/** SessionShareStore.turnPlace. */
export async function turnPlace(
  db: Database,
  channels: (
    ownerId: string,
    sessionId: string,
  ) => Promise<PrivateChannelPlace[]>,
  sessionId: string,
  attemptId: string,
  turnId: string,
): Promise<RequestPlace | null> {
  const sequence = parseTurnSequence(turnId);
  if (!UUID.test(sessionId) || sequence === null) return null;
  const [row] = await placeRows(
    db,
    and(
      eq(turns.sessionId, sessionId.toLowerCase()),
      eq(turns.sequence, sequence),
      eq(turns.attemptId, attemptId),
    ) as SQL,
  );
  return placeOf(row, channels);
}

/** SessionShareStore.approverCandidates. */
export async function approverCandidates(
  db: Database,
  workspaceId: string,
  agentId: string | null,
  requesterUserId: string | null,
): Promise<ApproverCandidate[]> {
  if (!UUID.test(workspaceId)) return [];
  const agent =
    agentId !== null && UUID.test(agentId) ? agentId.toLowerCase() : null;
  const requester =
    requesterUserId !== null && UUID.test(requesterUserId)
      ? requesterUserId.toLowerCase()
      : null;
  const admin =
    agent === null
      ? sql<boolean>`false`
      : administers(db, workspaceId, memberships.userId, agent);
  const rows = await db
    .select({
      userId: memberships.userId,
      role: memberships.role,
      agentAdmin: sql<boolean>`(${admin})`,
    })
    .from(memberships)
    .innerJoin(
      users,
      and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
    )
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        isNull(memberships.disabledAt),
        or(
          inArray(memberships.role, [...WORKSPACE_MANAGER_ROLES]),
          requester === null ? undefined : eq(memberships.userId, requester),
          agent === null ? undefined : admin,
        ),
      ),
    )
    // The requester first: under the cap, a DM's only approver is never cut.
    .orderBy(
      requester === null
        ? sql`1`
        : sql`(${memberships.userId} = ${requester}) DESC`,
    )
    .limit(APPROVER_CANDIDATES_MAX);
  return rows.map((row) => ({
    userId: row.userId,
    role: row.role as WorkspaceRole,
    agentAdmin: row.agentAdmin === true,
  }));
}
