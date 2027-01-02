import {
  type PendingRequestKind,
  type PushRoot,
  ROOTED_REQUESTER_METHODS,
  type SessionShareScope,
} from "@werft-ai/contracts";
import type { ApprovalPlace, RequestPlace } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  behindPrivateChannel,
  channelKindOf,
} from "../access-control/index.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, sessions } from "../schema.ts";

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Whose request a push follow-up or a turn a wait woke carries on: the
 * requester of the turn that asked for the push or armed the wait.
 */
export function rootOf(turnAuth: unknown) {
  const auth = objectOf(turnAuth);
  return ROOTED_REQUESTER_METHODS.has(auth?.method)
    ? objectOf(auth?.root)
    : null;
}

/**
 * The comment on GitHub a turn goes on for, as the root it carries names it:
 * so for what the turn itself waited for, too. Null for any other turn.
 */
export function mentionIdOf(turnAuth: unknown): string | null {
  const id = rootOf(turnAuth)?.mention_id;
  return typeof id === "string" ? id : null;
}

/**
 * Whether the turn is a run of a person's own routine, or goes on with one,
 * as what the run waited for does.
 */
export const ofPersonRoutine = (turnAuth: unknown): boolean =>
  objectOf(turnAuth)?.method === "person_routine" ||
  rootOf(turnAuth)?.routine_id !== undefined;

/**
 * What a turn the platform queues keeps as its root: the requester of the
 * turn it carries on, or that turn's own root when it has one, so roots
 * never nest and later work traces back to the person who asked.
 */
export function requesterRootOf(turn: {
  requesterKind: string | null;
  requesterId: string | null;
  requesterAuth: unknown;
}): PushRoot {
  const inherited = rootOf(turn.requesterAuth) as PushRoot | null;
  const auth = objectOf(turn.requesterAuth);
  if (inherited !== null) {
    return auth?.method === "person_routine"
      ? { ...inherited, routine_id: auth.routine_id as string }
      : inherited;
  }
  const { carried_from: _carried, via, ...credential } = auth ?? {};
  return {
    requester_kind: turn.requesterKind,
    requester_id: turn.requesterId,
    requester_auth: auth === null ? null : credential,
    via: Array.isArray(via) ? via : [],
  };
}

/**
 * Whose standing a turn runs on: its root's where it carries someone's
 * request on, as the agent it names as its requester answers for no one.
 */
export function standingRequesterOf<
  T extends {
    actorId: string | null;
    requesterKind: string | null;
    requesterId: string | null;
    requesterAuth: unknown;
  },
>(turn: T) {
  if (rootOf(turn.requesterAuth) === null) return turn;
  const root = requesterRootOf(turn);
  return {
    actorId: null,
    requesterKind: root.requester_kind,
    requesterId: root.requester_id,
    requesterAuth: root.requester_auth as T["requesterAuth"],
  };
}

/** The kind of the turn that asked: a push follow-up's or a woken turn's root's. */
function askingKind(row: { turnKind: string | null; turnAuth: unknown }) {
  const root = rootOf(row.turnAuth);
  return root !== null ? root.requester_kind : row.turnKind;
}

/**
 * Whether the turn is a routine's run, or the agent's own that carries one
 * on (`carriesRoutine`): no person waits on it.
 */
export function askedUnattended(row: {
  turnKind: string | null;
  turnAuth: unknown;
  carriesRoutine?: boolean;
}): boolean {
  const asking = askingKind(row);
  return (
    asking === "routine" || (asking === "agent" && row.carriesRoutine === true)
  );
}

/**
 * Each session's own row says the people or team choice its share row keeps,
 * and nothing where it keeps none: a release that does not read the kept
 * choice takes the session for a shared one by it, not for its starter's own.
 * The caller holds the sessions and just wrote their shares. Work handed on
 * says its own share there.
 */
export async function repeatKeptShares(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  await tx.execute(sql`
    UPDATE sessions s SET handed_share_scope = sh.chosen_scope
    FROM session_shares sh
    WHERE s.id = ANY(${sql.param(sessionIds)}::uuid[]) AND sh.session_id = s.id
      AND s.handed_by_agent_id IS NULL
      AND s.handed_share_scope IS DISTINCT FROM sh.chosen_scope`);
}

/** The channel a session's own conversation is in, by whether it is private. */
const channelOfSession = (kind: "private" | "public") =>
  readEach(async (db, asked: [ownerId: string, sessionId: string][]) => {
    const answers = await rowsOfEach<{
      conversationId: string;
      agentId: string;
      channelId: string;
      kindKnown: boolean;
    }>(
      db,
      {
        owner_id: ["text", asked.map(([owner]) => owner)],
        session_id: ["uuid", asked.map(([, session]) => session)],
      },
      sql`SELECT c.id AS "conversationId", c.agent_id AS "agentId",
          c.channel_id AS "channelId",
          (${channelKindOf(sql`c`)} IS NOT NULL) AS "kindKnown"
        FROM ${sessions}
        JOIN conversations c ON c.id = ${sessions.parentConversationId}
        WHERE ${sessions.id} = asked.session_id
          AND ${sessions.ownerId} = asked.owner_id
          AND ${kind === "private" ? sql`` : sql`NOT`} ${behindPrivateChannel}
          AND c.kind = 'channel' AND c.channel_id IS NOT NULL`,
    );
    return answers.map((rows) =>
      rows.map(({ kindKnown, ...place }) =>
        kindKnown ? place : { ...place, kindUnknown: true as const },
      ),
    );
  });
// Apart, so the one is never answered with the other's channels.
export const privateChannelOf = channelOfSession("private");
export const publicChannelOf = channelOfSession("public");

export const kindOfRequest = readEach(
  async (
    db,
    asked: [ownerId: string, sessionId: string, requestId: string][],
  ) =>
    (
      await rowsOfEach<{ kind: PendingRequestKind }>(
        db,
        {
          owner_id: ["text", asked.map(([owner]) => owner)],
          session_id: ["uuid", asked.map(([, session]) => session)],
          request_id: ["text", asked.map(([, , request]) => request)],
        },
        sql`SELECT p.kind FROM ${pendingRequests} p
          JOIN ${sessions} s ON s.id = p.session_id
          WHERE s.owner_id = asked.owner_id AND s.id = asked.session_id
            AND p.request_id = asked.request_id`,
      )
    ).map(([row]) => row?.kind ?? null),
);

/**
 * The place a session's requests are asked in. A routine's run is asked
 * where no one waits on it, wherever it runs, and so is the agent's own turn
 * that carries a routine's run on (`carriesRoutine`). The agent's own turn
 * after a person's word is asked as that person's turn is. A DM is its
 * person's alone; a channel no binding calls public is private. A Slack
 * session with no conversation is held to its requester, like a DM. A
 * session kept private is its starter's before any of these, as it is shared
 * now and not when the turn asked. So is one that does another agent's work:
 * its starter is the person whose request it was, and no thread shows it.
 */
export function approvalPlaceOf(row: {
  shareScope: SessionShareScope | null;
  handed: boolean;
  conversationKind: string | null;
  behind: boolean;
  channel: string | null;
  creatorApiKeyId: string | null;
  turnKind: string | null;
  turnAuth: unknown;
  /**
   * The last input before the turn that was not the agent's own is a turn
   * of one of its agent's routines.
   */
  carriesRoutine?: boolean;
}): ApprovalPlace {
  if (row.handed || row.shareScope === "private") return "private_session";
  if (askedUnattended(row)) return "scheduled";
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
 * push follow-up or a turn a wait woke: the person who asked answers), or
 * the creator of the key that asked. The agent's own turn is the person's
 * whose word it carries on, if the last input before it was a person's. A turn
 * a bot or the platform asked for has no requester. Only a turn from before
 * requesters were kept falls back to its actor, then to whoever started the
 * session.
 */
export function requesterOfPlace(row: {
  turnKind: string | null;
  turnRequester: string | null;
  turnKeyCreator: string | null;
  /** The creator of the key the root turn was asked with. */
  rootKeyCreator?: string | null;
  turnAuth: unknown;
  turnActor?: string | null;
  creatorUserId: string | null;
  creatorKeyCreator: string | null;
  /** The person whose word the agent's own turn carries on. */
  causeUserId?: string | null;
}): string | null {
  const root = rootOf(row.turnAuth);
  const [kind, id] =
    root !== null
      ? [root.requester_kind, root.requester_id]
      : [row.turnKind, row.turnRequester];
  if (kind === "user") return typeof id === "string" ? id : null;
  if (kind === "agent" && root === null) return row.causeUserId ?? null;
  if (kind === "api_key") {
    return (root === null ? row.turnKeyCreator : row.rootKeyCreator) ?? null;
  }
  if (kind !== null && kind !== undefined) return null;
  return row.turnActor ?? row.creatorUserId ?? row.creatorKeyCreator;
}

/** The place and its people as the approver table reads them, channels aside. */
export function placeRead(
  row: Parameters<typeof approvalPlaceOf>[0] &
    Parameters<typeof requesterOfPlace>[0] &
    Pick<RequestPlace, "workspaceId" | "agentId">,
): Omit<RequestPlace, "channels"> {
  const place = approvalPlaceOf(row);
  return {
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    place,
    requesterUserId: requesterOfPlace(row),
    ...(place === "private_session" && { holderUserId: row.creatorUserId }),
    ...(askedUnattended(row) && { unattended: true as const }),
  };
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

/**
 * Whether an allow of one call covers that call where the turn carrying it on
 * makes it: as an allow kept for the session does, and also where no person
 * asked for either turn, as with a routine's run.
 */
export function onceAllowCovers(
  granted: RequestPlace | null,
  asked: RequestPlace | null,
): boolean {
  return (
    sessionAllowCovers(granted, asked) ||
    (granted !== null &&
      asked !== null &&
      granted.place === asked.place &&
      granted.requesterUserId === null &&
      asked.requesterUserId === null)
  );
}
