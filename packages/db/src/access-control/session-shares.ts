import type {
  ConversationKind,
  ConversationTopicId,
  ListAuditTargetsResponse,
  PendingRequestKind,
  SessionRelation,
  SessionShareScope,
  SessionStatus,
} from "@werft-ai/contracts";
import type {
  ApprovalPlace,
  PrivateChannelPlace,
  RequestPlace,
  SessionReachAct,
  SessionShare,
  SessionShareStore,
  SessionViewer,
  SessionViewerIdentity,
  SetSessionShareInput,
  SetSessionShareResult,
} from "@werft-ai/platform";
import { decideReach, receiptActorOf } from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  not,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { notifyAfterCommit } from "../commit-notices.ts";
import { parseTurnSequence, UUID } from "../control-shared.ts";
import { auditRowHiddenAt, listedTurns } from "../conversations/index.ts";
import {
  decodeAuditTargetCursor,
  encodeAuditTargetCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { turnCarriesRoutine } from "../github/index.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  apiKeys,
  conversations,
  conversationTurns,
  memberships,
  memberTeams,
  pendingRequests,
  sessionShares,
  sessionShareTargets,
  sessions,
  turns,
  users,
} from "../schema.ts";
import {
  approvalPlaceOf,
  insertPrincipalReceipt,
  repeatKeptShares,
  requestAskedOnlyBy,
  requesterOfPlace,
  sessionCleanedUp,
  sessionCleanedUpAt,
  sessionFrozen,
  sessionHiddenByAdmin,
  sessionHidingOf,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { approverCandidatePages } from "./approver-candidates.ts";
import { sessionCleanupHid } from "./cleaned-sessions.ts";
import { codeChannelOpenTo, codeChannelPlaces } from "./code-channel-door.ts";
import {
  channelKindOf,
  conversationSeenBy,
  type Ids,
  uuidIn,
  uuidOrNull,
} from "./conversation-visibility.ts";
import { guestsAlone } from "./guest-work.ts";
import { outsideKindOfUser } from "./linked-slack-accounts.ts";
import {
  sessionAccessOf,
  sessionsOnlyViewedBy,
} from "./memory-folder-readers.ts";
import { lockPeople } from "./people-locks.ts";
import { notifyPermissionChange } from "./permission-store.ts";
import { agentUsable, hasAgentRelation, workspaceAdmin } from "./relations.ts";
import {
  insideTeamAt,
  openedToTeamAt,
  openedToTeamNames,
  openToWorkspace,
  personInsideTeamAt,
  sessionMadeAt,
} from "./session-team.ts";

/**
 * The scope the share row `share` names: the people or team chosen, if kept.
 * Only as of the revision it was kept at: any later write of the row stands.
 */
export function scopeOfShare(share: SQL): SQL {
  return sql`CASE WHEN ${share}.chosen_revision = ${share}.revision THEN ${share}.chosen_scope ELSE ${share}.scope END`;
}

/**
 * The share scope of `session` (a sessions row or alias), of a share row
 * `among` those that count; no row is the workspace default. The one way to
 * read it: work handed on has a share row that says `private` wherever it
 * came from, as a release from before handed work shows that to its starter
 * alone, and says on its own row what it is here (`handedScope`). On any
 * other session that column only repeats a kept choice (`repeatKeptShares`).
 */
export function readScope(session: SQL, among: SQL = sql``): SQL {
  return sql`coalesce(CASE WHEN ${session}.handed_by_agent_id IS NOT NULL THEN ${session}.handed_share_scope END, (SELECT ${scopeOfShare(sql`osh`)} FROM session_shares osh WHERE osh.session_id = ${session}.id${among}), 'workspace')`;
}

/**
 * `readScope` of a session that may be purged, its share gone with its content:
 * as the purge wrote it down, null for one from before it did.
 */
export const scopeOnceRead = (session: SQL): SQL =>
  sql`(SELECT CASE WHEN pu.state IN ('purging', 'purged') THEN pu.share_scope ELSE ${readScope(session)} END FROM (SELECT 1) one LEFT JOIN session_cleanups pu ON pu.session_id = ${session}.id)`;

/**
 * The people or team chosen for the sessions stay chosen as their channel
 * becomes `kind`: a share moves to `chosen_scope` while the channel is private
 * and back once it is public, so `readScope` says the same throughout
 * (`repeatKeptShares` too). The caller holds the sessions. The open streams of
 * each one written are woken: who passes the door changed.
 */
export async function keepChosenShares(
  tx: Database,
  sessionIds: readonly string[],
  kind: "public_channel" | "private_channel",
): Promise<void> {
  const among = sql`sh.session_id = ANY(${sql.param(sessionIds)}::uuid[])`;
  const written = rowsOf<{ session_id: string }>(
    await tx.execute(
      kind === "private_channel"
        ? sql`
          UPDATE session_shares sh SET chosen_scope = scope,
            chosen_revision = revision, scope = 'private'
          WHERE ${among} AND scope IN ('people', 'team')
          RETURNING session_id`
        : sql`
          UPDATE session_shares sh SET scope = chosen_scope,
            chosen_scope = NULL, chosen_revision = NULL
          WHERE ${among} AND chosen_revision = revision
          RETURNING session_id`,
    ),
  );
  const ids = written.map((row) => row.session_id);
  if (ids.length > 0) await repeatKeptShares(tx, ids);
  for (const session_id of ids) {
    await notifyAfterCommit(tx, "session_events", session_id);
  }
}

// The share of the session the enclosing query reads from `sessions`.
export const shareScope = readScope(sql`${sessions}`);

/**
 * The session the enclosing query reads from `sessions` sits behind a private
 * channel's door: its share says so, or its parent conversation is a channel no
 * binding calls public. A kind not known counts as private, so it hides rather
 * than leaks. The one test of it, for every read and act.
 */
export const behindPrivateChannel = behindDoor(shareScope);

/** The same of a session that may be purged; null when nothing says. */
export const onceBehindPrivateChannel = behindDoor(
  scopeOnceRead(sql`${sessions}`),
);

function behindDoor(scope: SQL): SQL {
  return sql`(${scope} = 'private_channel' OR EXISTS (SELECT 1 FROM ${conversations} pc WHERE pc.id = ${sessions}.parent_conversation_id AND pc.kind = 'channel' AND ${channelKindOf(sql`pc`)} IS DISTINCT FROM 'public_channel'))`;
}

/** Its parent conversation is a channel a binding calls public. */
export const inPublicChannel = sql`EXISTS (SELECT 1 FROM ${conversations} oc WHERE oc.id = ${sessions}.parent_conversation_id AND oc.kind = 'channel' AND ${channelKindOf(sql`oc`)} = 'public_channel')`;

// Session share scopes. Lock order: the people involved (users, then
// memberships), the session, the named teams, then the share row; the whole
// order is in requester-locks.ts.

// The creator branches of sessionVisibleTo: the caller holds the session
// now, which is not the starter for one taken over before takeover was removed.
function ownedBy(viewer: SessionViewerIdentity): SQL[] {
  const userId = uuidOrNull(viewer.userId);
  const apiKeyId = uuidOrNull(viewer.apiKeyId);
  return [
    ...(userId === null ? [] : [sql`${sessions.createdByUserId} = ${userId}`]),
    // A key's session is its key's: the key stands where a creator would.
    ...(apiKeyId === null
      ? []
      : [
          sql`(${sessions.createdByUserId} IS NULL AND ${sessions.createdByApiKeyId} = ${apiKeyId})`,
        ]),
  ];
}

// The share branches of sessionVisibleTo: a people or team share names the
// caller.
function sharedWith(viewer: SessionViewerIdentity): SQL[] {
  const userId = uuidOrNull(viewer.userId);
  return userId === null ? [] : sharedWithPerson(userId);
}

function sharedWithPerson(userId: string | SQL): SQL[] {
  return [
    sql`(${shareScope} = 'people' AND EXISTS (SELECT 1 FROM session_share_targets st WHERE st.session_id = ${sessions.id} AND st.user_id = ${userId}))`,
    sql`(${shareScope} = 'team' AND EXISTS (SELECT 1 FROM session_share_targets st JOIN member_teams mt ON mt.id = st.team_id AND mt.archived_at IS NULL JOIN member_team_members mm ON mm.team_id = mt.id AND mm.removed_at IS NULL WHERE st.session_id = ${sessions.id} AND mm.user_id = ${userId}))`,
  ];
}

// Turn 1's actor, which a takeover leaves alone; created_by_user_id where turn
// 1 names no one (older rows). Qualified by hand: turns has an id of its own.
export const sessionStarter = sql`coalesce((SELECT t.actor_id FROM ${turns} t WHERE t.session_id = ${sessions}.id AND t.sequence = 1), ${sessions}.created_by_user_id)`;

// relation=started: the caller started the session, whoever holds it now.
function startedBy(viewer: SessionViewerIdentity): SQL[] {
  const userId = uuidOrNull(viewer.userId);
  const apiKeyId = uuidOrNull(viewer.apiKeyId);
  return [
    ...(userId === null ? [] : [sql`${sessionStarter} = ${userId}`]),
    ...(apiKeyId === null
      ? []
      : [
          sql`(${sessionStarter} IS NULL AND ${sessions}.created_by_api_key_id = ${apiKeyId})`,
        ]),
  ];
}

/** A SessionViewer, whose channels a row of the statement may carry. */
type DoorViewer = Omit<SessionViewer, "privateChannels" | "guest"> & {
  privateChannels?: Ids;
  guest?: { publicIn: Ids; dms: boolean };
};

const anyOf = (branches: SQL[]): SQL =>
  branches.length === 0 ? sql`false` : sql`(${sql.join(branches, sql` OR `)})`;

/**
 * Whether `viewer`, who sees the session row the enclosing query reads from
 * `sessions`, is also told what it cost: the people inside the team that
 * managed its agent when it was made, and whoever started it, whose own usage
 * it is. Everyone else it is open to sees the session without a cost. What a
 * session spent in one team's time, `at` a moment of it, is for that team
 * (`sessionParts`).
 */
export function sessionCostSeenBy(
  db: Database,
  viewer: SessionViewerIdentity,
  at: SQL = sessionMadeAt,
): SQL {
  const userId = uuidOrNull(viewer.userId);
  return anyOf([
    sql`${sessions}.workspace_id IS NULL`,
    // Of a session with no agent to be inside of, too.
    ...(userId === null
      ? []
      : [workspaceAdmin(db, sql`${sessions}.workspace_id`, userId)]),
    ...insideTeamAt(db, viewer, at),
    ...startedBy(viewer),
  ]);
}

/** Those of `ids` whose cost `viewer` is told. */
export async function sessionCostsSeen(
  db: Database,
  viewer: SessionViewerIdentity,
  ids: string[],
): Promise<Set<string>> {
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(inArray(sessions.id, ids), sessionCostSeenBy(db, viewer)));
  return new Set(rows.map((row) => row.id));
}

/**
 * Whether `viewer` sees the session row the enclosing query reads from
 * `sessions`. One predicate for a decision on one session and for a list,
 * so what a list shows and what a detail answers never disagree.
 *
 * The door of where it was asked for comes first, whoever made it or is named
 * on it: who may see the conversation (`conversationSeenBy`). A session no
 * conversation asked for has none. Then its share: `workspace` reaches every
 * member, save that a session of an agent with a managing team reaches only
 * those inside the team it was opened to (session-team.ts), and in a public
 * channel those who may use the agent. Who is in that team is read at this
 * decision; a new managing team is not it. A guest is held from one told of other
 * channels, whichever channels they are in. Work another session handed on is
 * seen by those who see that session as well.
 *
 * With `act`, whether they may do that to it instead (`decideReach`).
 * `ofThousands`: the same answer, asked of so many sessions that the agents
 * the viewer is inside of are better looked up once for all than again for
 * each. `"givers_first"`: that, in a statement that holds the rule many times
 * and begins with `seenGivers`, so that the rule of the sessions that handed
 * work on is planned and asked once.
 */
export function sessionVisibleTo(
  db: Database,
  viewer: DoorViewer,
  act: SessionReachAct = "view_session",
  ofThousands: boolean | "givers_first" = false,
): SQL {
  const door = doorOpenTo(viewer);
  // The conversation is its giver's agent's: who reads the work may use the
  // agent that does it too, whichever way they come to it.
  const uses = sql`(${sessions}.handed_by_agent_id IS NULL OR EXISTS (SELECT 1 FROM ${agentReleases} har WHERE har.id = ${sessions}.agent_release_id AND ${uuidIn(sql`har.agent_id`, viewer.agentIds)}))`;
  const own = withinShare(db, viewer, act, door, ofThousands !== false);
  if (ofThousands === "givers_first") {
    return sql`(${uses} AND ${own} AND (${sessions}.handed_from_session_id IS NULL OR ${sessions}.handed_from_session_id IN (SELECT sg.id FROM seen_givers sg)))`;
  }
  return sql`(${uses} AND ${andOfGiver(
    own,
    // Few sessions have a giver: each is asked about by itself.
    withinShare(db, viewer, "view_session", door),
  )})`;
}

/**
 * `rule` of the session the enclosing query reads from `sessions`, and
 * `giverRule` of the session that handed it its work, if one did: read under
 * the same name, so one text of the rule serves both. It goes one step, as
 * handed work hands nothing on. A giver whose content is cleaned up lost its
 * share with it, so it lets nobody through.
 */
export const andOfGiver = (rule: SQL, giverRule: SQL): SQL =>
  sql`(${rule} AND (${sessions}.handed_from_session_id IS NULL OR EXISTS (SELECT 1 FROM (SELECT giver.* FROM ${sessions} giver WHERE giver.id = ${sessions}.handed_from_session_id AND NOT ${sessionCleanedUp(sql`giver.id`)}) AS ${sql.identifier("sessions")} WHERE ${giverRule})))`;

/**
 * What a statement that asks `sessionVisibleTo` `"givers_first"` begins with:
 * of the owner's sessions that handed work on, those the viewer sees. Without
 * it the statement fails.
 */
export const seenGivers = (
  db: Database,
  ownerId: string,
  viewer: SessionViewer,
): SQL =>
  sql`WITH seen_givers AS MATERIALIZED (SELECT ${sessions.id} FROM ${sessions} WHERE ${sessions.id} IN (SELECT hs.handed_from_session_id FROM ${sessions} hs WHERE hs.owner_id = ${ownerId} AND hs.handed_from_session_id IS NOT NULL) AND NOT ${sessionCleanedUp(sessions.id)} AND ${withinShare(db, viewer, "view_session", doorOpenTo(viewer), true)})`;

/** The session that handed another its work, unless its content is cleaned up. */
export async function giverSession(db: Database, sessionId: string) {
  const [giver] = await db
    .select({
      id: sessions.id,
      workspaceId: sessions.workspaceId,
      createdByUserId: sessions.createdByUserId,
      createdByApiKeyId: sessions.createdByApiKeyId,
      agentReleaseId: sessions.agentReleaseId,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, sessionId),
        sql`NOT ${sessionCleanedUp(sessions.id)}`,
      ),
    )
    .limit(1);
  return giver;
}

/**
 * Whether the person `userId`, whom the enclosing query reads, may control
 * `session`: `sessionVisibleTo` for `"control"`, of one who passed its door as
 * they wrote there, which only Slack could tell again.
 */
export const controlledByWriter = (
  db: Database,
  session: SQL,
  userId: SQL,
): SQL =>
  sql`EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions}.id = ${session} AND ${anyOf(
    [
      sql`${shareScope} = 'private_channel'`,
      sql`(${shareScope} = 'workspace' AND ${anyOf([
        sql`${sessions}.workspace_id IS NULL`,
        openToWorkspace,
        personInsideTeamAt(db, userId, openedToTeamAt),
      ])})`,
      sql`${sessions}.created_by_user_id = ${userId}`,
      ...sharedWithPerson(userId),
    ],
  )})`;

/** `sessionVisibleTo` of a session neither the cleanup nor an owner hid. */
export const sessionShownTo = (db: Database, viewer: SessionViewer): SQL =>
  sql`(${sessionVisibleTo(db, viewer)} AND NOT ${sessionCleanedUp(sessions.id)})`;

// The door of where the session was asked for. A share still the channel's
// holds its members alone, though the channel is public now.
const doorOpenTo = (viewer: DoorViewer): SQL => {
  const at = sql`${sessions}.parent_conversation_id`;
  return sql`${viewer.guest ? sql`NOT ${sessions}.closed_to_guests AND ` : sql``}(CASE WHEN ${shareScope} = 'private_channel' THEN ${uuidIn(at, presentIn(viewer))}
      WHEN ${at} IS NULL THEN true
      ELSE ${conversationVisibleTo(viewer, at)} END AND ${codeChannelOpenTo(sql`${sessions}.id`, presentIn(viewer))})`;
};

/**
 * Whether what the session spent at `at` adds to what `viewer`'s team spent,
 * though they may not see it: it was left to the agent's team, theirs then,
 * and past the door of where it was asked for, as was the session that handed
 * it its work. An amount, never its title or its id.
 */
export function sessionSpentForTeam(
  db: Database,
  viewer: SessionViewer,
  at: SQL,
): SQL {
  const left = sql`(${doorOpenTo(viewer)} AND ${shareScope} = 'workspace')`;
  return sql`(${andOfGiver(left, left)} AND ${anyOf(insideTeamAt(db, viewer, at))})`;
}

/** Whether `viewer` sees the conversation with the id `at`. */
export const conversationVisibleTo = (viewer: DoorViewer, at: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${conversations} oc WHERE oc.id = ${at} AND ${conversationSeenBy(
    {
      userId: viewer.userId,
      agentIds: viewer.agentIds,
      presentIn: presentIn(viewer),
      ...(viewer.guest && { guest: viewer.guest }),
    },
    sql`oc`,
  )})`;

/**
 * Whether most of a workspace sees a session, or a conversation, by its id: a
 * public channel, or a session shared with the workspace that came of none
 * but one, and is not cleaned up. Tells what figures are worth keeping apart,
 * and permits nothing: who sees it is the two above's to say.
 */
export const placeMostlySeen = (session: SQL, conversation: SQL): SQL => {
  const publicChannel = (at: SQL) =>
    sql`EXISTS (SELECT 1 FROM ${conversations} oc WHERE oc.id = ${at}
      AND oc.kind = 'channel' AND ${channelKindOf(sql`oc`)} = 'public_channel')`;
  const at = sql`${sessions}.parent_conversation_id`;
  return sql`(${publicChannel(conversation)} OR EXISTS (SELECT 1 FROM ${sessions}
    WHERE ${sessions.id} = ${session} AND ${shareScope} = 'workspace'
      AND (${at} IS NULL OR ${publicChannel(at)})
      AND NOT ${sessionCleanedUp(sessions.id)}))`;
};

// The channels the viewer is in now; no key is a channel member.
const presentIn = <T extends Ids>(
  viewer: Pick<SessionViewer, "apiKeyId"> & { privateChannels?: T },
): T | readonly string[] =>
  viewer.apiKeyId === null ? (viewer.privateChannels ?? []) : [];

/** Recheck the database share for turns admitted under the channel policy:
 * which of the sessions are still shared with who asked. Slack membership
 * cannot be queried under the session lock, so a person's door is the
 * policy's call, and whether they may use the agent the caller's. A key never
 * passes a private channel's, including when the channel became private later.
 * One told of other channels goes on for no one known to be a guest by now.
 */
export async function submittedSessionsInShare(
  db: Database,
  workspaceId: string,
  sessionIds: readonly string[],
  viewer: SessionViewerIdentity,
): Promise<Set<string>> {
  const person = viewer.userId !== null && viewer.apiKeyId === null;
  const inShare = withinShare(
    db,
    viewer,
    "view_session",
    person ? sql`true` : sql`NOT ${behindPrivateChannel}`,
  );
  const rows = await db
    .select({ id: sessions.id, closedToGuests: sessions.closedToGuests })
    .from(sessions)
    .where(
      and(inArray(sessions.id, [...sessionIds]), andOfGiver(inShare, inShare)),
    );
  const kind = rows.some((row) => row.closedToGuests)
    ? await outsideKindOfUser(db, workspaceId, viewer.userId)
    : null;
  const outside = kind === "guest" || kind === "external";
  const viewed = await sessionsOnlyViewedBy(db, sessionIds, viewer);
  return new Set(
    rows.flatMap((row) =>
      (row.closedToGuests && outside) || viewed.has(row.id) ? [] : [row.id],
    ),
  );
}

/**
 * What `act` lets someone do who may use the agent without being inside it, to
 * a workspace session of a public channel (`inPublicChannel`).
 */
export const usageReachesPublicly = (act: SessionReachAct): boolean =>
  decideReach({ relation: "member", place: "public_channel", act }).allowed;

// Past `door`, the share's own rule; a channel's share has no other. The door
// of a public channel has asked whether the viewer may use the agent. A guest
// let into the channel is given no more than before.
const withinShare = (
  db: Database,
  viewer: SessionViewerIdentity & Pick<DoorViewer, "guest">,
  act: SessionReachAct,
  door: SQL,
  ofThousands = false,
): SQL =>
  sql`(${door} AND ${anyOf([
    sql`${shareScope} = 'private_channel'`,
    ...(viewer.userId !== null &&
    viewer.guest === undefined &&
    usageReachesPublicly(act)
      ? [sql`(${shareScope} = 'workspace' AND ${inPublicChannel})`]
      : []),
    sql`(${shareScope} = 'workspace' AND ${workspaceWide(db, viewer, ofThousands)})`,
    ...ownedBy(viewer),
    ...sharedWith(viewer),
  ])})`;

const workspaceWide = (
  db: Database,
  viewer: SessionViewerIdentity,
  ofThousands = false,
): SQL =>
  anyOf([
    sql`${sessions}.workspace_id IS NULL`,
    openToWorkspace,
    ...insideTeamAt(db, viewer, openedToTeamAt, ofThousands),
  ]);

/**
 * Candidate sets that together hold every session sessionVisibleTo shows
 * `viewer`, each found from the viewer's side where an index allows: what
 * they made, what names them or one of their teams, their private channels,
 * the channels of the agents they may use, and the workspace-wide rest. None
 * is a grant: AND each with sessionVisibleTo. A count that stops early reads
 * each one apart, so a viewer who sees few sessions is not left scanning for
 * more. `ofThousands` as in sessionVisibleTo.
 */
export function sessionVisibilityBranches(
  db: Database,
  viewer: SessionViewer,
  ofThousands = false,
): SQL[] {
  const userId = uuidOrNull(viewer.userId);
  const owned = ownedBy(viewer);
  const present = presentIn(viewer);
  return [
    ...(owned.length === 0 ? [] : [anyOf(owned)]),
    ...(userId === null
      ? []
      : [
          sql`${sessions.id} IN (SELECT st.session_id FROM ${sessionShareTargets} st WHERE st.user_id = ${userId})`,
          sql`${sessions.id} IN (SELECT st.session_id FROM ${sessionShareTargets} st JOIN member_team_members mm ON mm.team_id = st.team_id AND mm.removed_at IS NULL WHERE mm.user_id = ${userId})`,
        ]),
    ...(present.length === 0
      ? []
      : [uuidIn(sql`${sessions}.parent_conversation_id`, present)]),
    ...(userId === null
      ? []
      : [
          sql`${sessions}.parent_conversation_id IN (SELECT uc.id FROM ${conversations} uc WHERE uc.kind = 'channel' AND ${uuidIn(sql`uc.agent_id`, viewer.agentIds)})`,
        ]),
    workspaceWide(db, viewer, ofThousands),
  ];
}

/**
 * How the session relates to `viewer`, to AND with sessionVisibleTo: on its
 * own it is no grant. `administered` follows the manager rows at this read,
 * as every decision does.
 */
export function sessionRelationIs(
  db: Database,
  viewer: SessionViewerIdentity,
  relation: Exclude<SessionRelation, "all">,
): SQL {
  switch (relation) {
    case "started":
      // An agent opened handed work: it is found where it was handed on.
      return sql`(${anyOf(startedBy(viewer))} AND ${sessions}.handed_by_agent_id IS NULL)`;
    case "shared":
      // IS NOT TRUE: a session no person started compares NULL, not false.
      return sql`(${anyOf(sharedWith(viewer))} AND ${anyOf(startedBy(viewer))} IS NOT TRUE)`;
    case "assigned": {
      const userId = uuidOrNull(viewer.userId);
      if (userId === null) return sql`false`;
      // Qualified by hand: agent_releases has an id of its own.
      return sql`EXISTS (SELECT 1 FROM ${agentReleases} ar WHERE ar.id = ${sessions}.agent_release_id AND ${hasAgentRelation(db, sql`${sessions}.workspace_id`, userId, sql`ar.agent_id`, "team_member")})`;
    }
  }
}

/**
 * How many live members read the session by sessionVisibleTo's own rule: of
 * those who pass the door of where it was asked for, its creator, the people
 * or teams it is shared with, and for `workspace` every member, or outside a
 * public channel only those inside its team. Each person once. Null where
 * a Slack channel's membership decides (a private channel), another session
 * does (handed work) or the session is in no workspace: none is a count of
 * members.
 */
export async function sessionAudienceCount(
  db: Database,
  sessionId: string,
): Promise<number | null> {
  if (!UUID.test(sessionId)) return null;
  const scope = shareScope;
  const reader = sql`aud_u.id`;
  // Qualified by hand: users, memberships and the share tables are read again
  // inside personInsideTeamAt and the scope.
  const result = await db.execute(sql`
    SELECT CASE WHEN ${sessions}.workspace_id IS NULL OR ${sessions}.handed_by_agent_id IS NOT NULL OR ${behindPrivateChannel} THEN NULL ELSE (
      SELECT count(DISTINCT aud_u.id)::int FROM ${users} aud_u
      JOIN ${memberships} aud_m ON aud_m.user_id = aud_u.id AND aud_m.workspace_id = ${sessions}.workspace_id AND aud_m.disabled_at IS NULL
      WHERE aud_u.disabled_at IS NULL AND (
        ${sessions}.parent_conversation_id IS NULL
        OR EXISTS (SELECT 1 FROM ${conversations} aud_c WHERE aud_c.id = ${sessions}.parent_conversation_id AND (aud_c.person_user_id = aud_u.id OR (aud_c.kind = 'channel' AND ${agentUsable(db, sql`aud_c.workspace_id`, { userId: reader, keyAgentId: null }, sql`aud_c.agent_id`)})))
      ) AND (
        aud_u.id = ${sessions}.created_by_user_id
        OR (${scope} = 'people' AND aud_u.id IN (SELECT aud_st.user_id FROM ${sessionShareTargets} aud_st WHERE aud_st.session_id = ${sessions}.id))
        OR (${scope} = 'team' AND aud_u.id IN (SELECT aud_mm.user_id FROM ${sessionShareTargets} aud_st JOIN member_teams aud_mt ON aud_mt.id = aud_st.team_id AND aud_mt.archived_at IS NULL JOIN member_team_members aud_mm ON aud_mm.team_id = aud_mt.id AND aud_mm.removed_at IS NULL WHERE aud_st.session_id = ${sessions}.id))
        OR (${scope} = 'workspace' AND (${openToWorkspace} OR ${inPublicChannel} OR ${personInsideTeamAt(db, reader, openedToTeamAt)}))
      )
    ) END AS count
    FROM ${sessions} WHERE ${sessions.id} = ${sessionId}`);
  return rowsOf<{ count: number | null }>(result)[0]?.count ?? null;
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value) => b.includes(value));

async function readShare(
  db: Database,
  ownerId: string,
  sessionId: string,
): Promise<SessionShare | null> {
  const [row] = await db
    .select({
      sessionId: sessions.id,
      scope: sql<string>`${shareScope}`,
      revision: sessionShares.revision,
      updatedBy: sessionShares.updatedBy,
      updatedAt: sessionShares.updatedAt,
      audienceLimited: sql<boolean>`(${sessions}.workspace_id IS NOT NULL AND NOT (${openToWorkspace}))`,
      audienceTeams: openedToTeamNames(),
      behindDoor: sql<boolean>`${behindPrivateChannel}`,
      publicChannel: sql<boolean>`${inPublicChannel}`,
    })
    .from(sessions)
    .leftJoin(sessionShares, eq(sessionShares.sessionId, sessions.id))
    .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)))
    .limit(1);
  if (!row) return null;
  const targets = await db
    .select({
      userId: sessionShareTargets.userId,
      teamId: sessionShareTargets.teamId,
    })
    .from(sessionShareTargets)
    .where(eq(sessionShareTargets.sessionId, sessionId))
    .orderBy(asc(sessionShareTargets.addedAt), asc(sessionShareTargets.id));
  // A row at revision 0 is the placeholder a first change locks on.
  const changed = row.revision !== null && row.revision > 0;
  const scope = (changed ? row.scope : "workspace") as SessionShareScope;
  const audience =
    scope === "private_channel" ||
    (row.behindDoor && (scope === "people" || scope === "team"))
      ? "channel_members"
      : row.behindDoor
        ? undefined
        : !row.audienceLimited
          ? "workspace"
          : row.publicChannel
            ? "agent_users"
            : "managing_team";
  return {
    sessionId: row.sessionId,
    scope,
    userIds: targets.flatMap((t) => (t.userId === null ? [] : [t.userId])),
    teamIds: targets.flatMap((t) => (t.teamId === null ? [] : [t.teamId])),
    revision: changed ? (row.revision ?? 0) : 0,
    updatedBy: changed ? row.updatedBy : null,
    updatedAt: changed ? row.updatedAt : null,
    audienceLimited: row.audienceLimited === true,
    ...(row.audienceLimited &&
      row.audienceTeams && { audienceTeams: row.audienceTeams }),
    ...(audience && { audience }),
  };
}

async function setShare(
  db: Database,
  input: SetSessionShareInput,
): Promise<SetSessionShareResult> {
  if (!UUID.test(input.sessionId)) return { outcome: "not_found" };
  const sessionId = input.sessionId.toLowerCase();
  const userIds =
    input.scope === "people"
      ? [...new Set(input.userIds.map((id) => id.toLowerCase()))].sort()
      : [];
  const teamIds =
    input.scope === "team"
      ? [...new Set(input.teamIds.map((id) => id.toLowerCase()))].sort()
      : [];
  if (![...userIds, ...teamIds].every((id) => UUID.test(id))) {
    return { outcome: "invalid_target" };
  }
  return db.transaction(async (tx) => {
    const people = await lockPeople(tx, input.workspaceId, [
      input.updatedBy,
      ...userIds,
    ]);
    const live = new Set(people.filter((p) => p.live).map((p) => p.userId));
    if (!live.has(input.updatedBy.toLowerCase())) {
      return { outcome: "actor_inactive" };
    }
    if (!userIds.every((id) => live.has(id))) {
      return { outcome: "invalid_target" };
    }
    // The session row before the teams and the share row (requester-locks.ts):
    // an input is judged wholly before or after this change, a first one too.
    // Not FOR UPDATE: a Slack line, holding its link, keys to this row.
    const [session] = await tx
      .select({
        id: sessions.id,
        preview: sessions.preview,
        createdByUserId: sessions.createdByUserId,
        handedByAgentId: sessions.handedByAgentId,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, sessionId),
          eq(sessions.ownerId, input.ownerId),
          eq(sessions.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
      .for("no key update");
    if (!session) return { outcome: "not_found" };
    if (session.handedByAgentId !== null) return { outcome: "handed_fixed" };
    // A preview stays its creator's alone: what the agent does before it is
    // published is not shown to the team.
    if (session.preview && input.scope !== "private") {
      return { outcome: "preview_fixed" };
    }
    // A change of the channel's kind holds the session too, so this stands.
    const [fixed] = await tx
      .select({
        scope: sql<SessionShareScope>`${shareScope}`,
        behindDoor: sql<boolean>`${behindPrivateChannel}`,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    const chosen = fixed?.scope === "people" || fixed?.scope === "team";
    // Only a session someone chose viewers of changes while its channel is
    // private, and it follows the channel again once that is public.
    if (
      fixed?.scope === "private_channel" ||
      (chosen && fixed.behindDoor && input.scope === "workspace")
    ) {
      return { outcome: "channel_fixed" };
    }
    // What only its owner saw may hold what their own accounts read; the
    // team carries on in a new session instead.
    if (fixed?.scope === "private" && input.scope !== "private") {
      return { outcome: "private_fixed" };
    }
    // Nobody would see it or answer its requests. One already so stays.
    if (
      input.scope === "private" &&
      fixed?.scope !== "private" &&
      session.createdByUserId === null
    ) {
      return { outcome: "no_starter" };
    }
    if (teamIds.length > 0) {
      const teams = await tx
        .select({ id: memberTeams.id })
        .from(memberTeams)
        .where(
          and(
            eq(memberTeams.workspaceId, input.workspaceId),
            inArray(memberTeams.id, teamIds),
            isNull(memberTeams.archivedAt),
          ),
        )
        .orderBy(asc(memberTeams.id))
        .for("share");
      if (teams.length !== teamIds.length) {
        return { outcome: "invalid_target" };
      }
    }
    // Opened to the agent's team of this moment: a change of that team waits
    // for this one, or this one for it, and the clock below follows.
    if (input.scope === "workspace") {
      await tx
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentReleases, eq(agentReleases.agentId, agents.id))
        .innerJoin(sessions, eq(sessions.agentReleaseId, agentReleases.id))
        .where(eq(sessions.id, sessionId))
        .for("share", { of: agents });
    }
    // Two first changes would otherwise both find no row to lock.
    await tx
      .insert(sessionShares)
      .values({
        sessionId,
        ownerId: input.ownerId,
        workspaceId: input.workspaceId,
        scope: "workspace",
        revision: 0,
      })
      .onConflictDoNothing();
    const [locked] = await tx
      .select({ revision: sessionShares.revision })
      .from(sessionShares)
      .where(eq(sessionShares.sessionId, sessionId))
      .for("update");
    const current = await readShare(tx, input.ownerId, sessionId);
    if (!locked || !current) return { outcome: "not_found" };
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== current.revision
    ) {
      return {
        outcome: "revision_conflict",
        currentRevision: current.revision,
      };
    }
    if (
      current.scope === input.scope &&
      sameSet(current.userIds, userIds) &&
      sameSet(current.teamIds, teamIds)
    ) {
      return { outcome: "unchanged", share: current };
    }
    const now = new Date();
    const kept =
      fixed?.behindDoor && (input.scope === "people" || input.scope === "team")
        ? input.scope
        : null;
    await tx
      .update(sessionShares)
      .set({
        scope: kept === null ? input.scope : "private",
        chosenScope: kept,
        chosenRevision: kept && current.revision + 1,
        revision: current.revision + 1,
        updatedBy: input.updatedBy,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(eq(sessionShares.sessionId, sessionId));
    await repeatKeptShares(tx, [sessionId]);
    await tx
      .delete(sessionShareTargets)
      .where(eq(sessionShareTargets.sessionId, sessionId));
    const targets = [
      ...userIds.map((userId) => ({ userId, teamId: null })),
      ...teamIds.map((teamId) => ({ userId: null, teamId })),
    ];
    if (targets.length > 0) {
      await tx.insert(sessionShareTargets).values(
        targets.map((target) => ({
          id: crypto.randomUUID(),
          workspaceId: input.workspaceId,
          sessionId,
          ...target,
          addedBy: input.updatedBy,
          addedAt: now,
        })),
      );
    }
    await insertPrincipalReceipt(tx, input.principal, {
      id: input.receiptId,
      ownerId: input.ownerId,
      actor: receiptActorOf(input.principal),
      operation: "share_session",
      targetRef: { session_id: sessionId, turn_id: null, request_id: null },
      status: "succeeded",
      result: { scope: input.scope },
    });
    // Open streams re-read on this wakeup, and one that can no longer see
    // the session is refused there and ends.
    await notifyAfterCommit(tx, "session_events", sessionId);
    await notifyPermissionChange(tx, input.workspaceId);
    const share = await readShare(tx, input.ownerId, sessionId);
    if (!share) throw new Error("session share vanished inside its write");
    return { outcome: "changed", share };
  });
}

/**
 * privateChannels(ownerId, null): the conversations of every channel the
 * owner's sessions sit behind the door of, as behindPrivateChannel reads it.
 * It walks the owner's distinct parent conversations on
 * sessions_owner_parent_idx, one probe each, rather than every session:
 * every session of a channel no binding calls public is behind its door, so
 * one session of it is enough; a public channel's count only through a
 * session shared `private_channel`. For `public`, publicChannels(ownerId,
 * null): every channel a binding calls public.
 */
export async function ownerPrivateChannels(
  db: Database,
  ownerId: string,
  kind: "private" | "public" = "private",
): ReturnType<SessionShareStore["privateChannels"]> {
  const wanted =
    kind === "public"
      ? sql`k.kind = 'public_channel'`
      : sql`(k.kind IS DISTINCT FROM 'public_channel' OR EXISTS (
          SELECT 1 FROM ${sessions} cs
          WHERE cs.owner_id = ${ownerId} AND cs.parent_conversation_id = c.id
            AND ${readScope(sql`cs`)} = 'private_channel'))`;
  const rows = rowsOf<{
    conversation_id: string;
    agent_id: string;
    channel_id: string;
    kind_known: boolean;
  }>(
    await db.execute(sql`
      WITH RECURSIVE parents(id) AS (
        (SELECT parent_conversation_id FROM ${sessions}
         WHERE owner_id = ${ownerId} AND parent_conversation_id IS NOT NULL
         ORDER BY parent_conversation_id LIMIT 1)
        UNION ALL
        SELECT (SELECT ps.parent_conversation_id FROM ${sessions} ps
                WHERE ps.owner_id = ${ownerId} AND ps.parent_conversation_id > parents.id
                ORDER BY ps.parent_conversation_id LIMIT 1)
        FROM parents WHERE parents.id IS NOT NULL
      )
      SELECT c.id AS conversation_id, c.agent_id, c.channel_id,
             (k.kind IS NOT NULL) AS kind_known
      FROM parents
      JOIN ${conversations} c ON c.id = parents.id
      CROSS JOIN LATERAL (SELECT ${channelKindOf(sql`c`)} AS kind) k
      WHERE c.kind = 'channel' AND c.channel_id IS NOT NULL
        AND ${wanted}
      ORDER BY c.id`),
  );
  return rows.map((row) => {
    const place = {
      conversationId: row.conversation_id,
      agentId: row.agent_id,
      channelId: row.channel_id,
    };
    return row.kind_known ? place : { ...place, kindUnknown: true as const };
  });
}

async function sessionChannels(
  db: Database,
  ownerId: string,
  sessionId: string | null,
  kind: "private" | "public",
): ReturnType<SessionShareStore["privateChannels"]> {
  if (sessionId === null) return ownerPrivateChannels(db, ownerId, kind);
  if (!UUID.test(sessionId)) return [];
  const channelOf = kind === "private" ? privateChannelOf : publicChannelOf;
  return channelOf(db, ownerId, sessionId.toLowerCase());
}

const channelOfSession = (kind: "private" | "public") =>
  readEach(async (db, asked: [ownerId: string, sessionId: string][]) => {
    const rows = await db
      .select({
        ownerId: sessions.ownerId,
        sessionId: sessions.id,
        conversationId: conversations.id,
        agentId: conversations.agentId,
        channelId: sql<string>`${conversations.channelId}`,
        kindKnown: sql<boolean>`(${channelKindOf(sql`${conversations}`)} IS NOT NULL)`,
      })
      .from(sessions)
      .innerJoin(
        conversations,
        eq(conversations.id, sessions.parentConversationId),
      )
      .where(
        and(
          inArray(
            sessions.id,
            asked.map(([, session]) => session),
          ),
          kind === "private"
            ? behindPrivateChannel
            : sql`NOT ${behindPrivateChannel}`,
          eq(conversations.kind, "channel"),
          isNotNull(conversations.channelId),
        ),
      );
    return asked.map(([ownerId, sessionId]) =>
      rows.flatMap(
        ({ ownerId: owner, sessionId: session, kindKnown, ...place }) =>
          owner !== ownerId || session !== sessionId
            ? []
            : [kindKnown ? place : { ...place, kindUnknown: true as const }],
      ),
    );
  });
// Apart, so the one is never answered with the other's channels.
const privateChannelOf = channelOfSession("private");
const publicChannelOf = channelOfSession("public");

/**
 * SessionShareStore.visibleTo. Each session is asked about with the channels
 * found for it alone: another's, though the same person is in it, would open
 * work one of its sessions handed on.
 */
const visibleToEach = readEach(
  async (
    db,
    asked: [
      ownerId: string,
      sessionId: string,
      viewer: SessionViewer,
      act: SessionReachAct | undefined,
    ][],
  ): Promise<boolean[]> => {
    const seen = asked.map(() => false);
    const alike: Record<string, number[]> = {};
    asked.forEach(
      ([ownerId, , { privateChannels: _, guest, ...viewer }, act], at) => {
        const key = JSON.stringify([ownerId, viewer, guest?.dms, act]);
        alike[key] = [...(alike[key] ?? []), at];
      },
    );
    await Promise.all(
      Object.values(alike).map(async (places) => {
        const calls = places.map((at) => asked[at] as (typeof asked)[number]);
        const [ownerId, , viewer, act] = calls[0] as (typeof asked)[number];
        const listed = (ids: readonly string[] = []) =>
          `{${ids.filter((id) => UUID.test(id)).join(",")}}`;
        const rows = await rowsOfEach(
          db,
          {
            session_id: ["uuid", calls.map(([, session]) => session)],
            present: [
              "text",
              calls.map(([, , of]) => listed(of.privateChannels)),
            ],
            public_in: [
              "text",
              calls.map(([, , of]) => listed(of.guest?.publicIn)),
            ],
          },
          sql`SELECT ${sessions.id} FROM ${sessions}
            WHERE ${sessions.id} = asked.session_id
              AND ${sessions.ownerId} = ${ownerId}
              AND ${sessionVisibleTo(
                db,
                {
                  ...viewer,
                  privateChannels: sql`asked.present::uuid[]`,
                  ...(viewer.guest && {
                    guest: {
                      publicIn: sql`asked.public_in::uuid[]`,
                      dms: viewer.guest.dms,
                    },
                  }),
                },
                act,
              )}`,
        );
        places.forEach((at, i) => {
          seen[at] = rows[i]?.length === 1;
        });
      }),
    );
    return seen;
  },
);

const kindOfRequest = readEach(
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

export function createPostgresSessionShareStore(
  db: Database,
): SessionShareStore {
  return {
    async visibleTo(ownerId, sessionId, viewer, act) {
      return (
        UUID.test(sessionId) &&
        visibleToEach(db, ownerId, sessionId, viewer, act)
      );
    },

    async cleanedUp(ownerId, sessionId) {
      if (!UUID.test(sessionId)) return null;
      return sessionCleanedUpAt(db, ownerId, sessionId.toLowerCase());
    },

    async hiddenByAdmin(sessionId) {
      return (
        UUID.test(sessionId) && (await sessionHidingOf(db, sessionId)) !== null
      );
    },

    async frozen(ownerId, sessionId) {
      if (!UUID.test(sessionId)) return false;
      const [row] = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.id, sessionId.toLowerCase()),
            eq(sessions.ownerId, ownerId),
            sessionFrozen(),
          ),
        )
        .limit(1);
      return row !== undefined;
    },

    async shareAccess(_ownerId, sessionId, viewer) {
      const only = await sessionsOnlyViewedBy(db, [sessionId], viewer);
      return only.size > 0 ? "view" : "continue";
    },

    async privateChannels(ownerId, sessionId) {
      const [asked, moved] = await Promise.all([
        sessionChannels(db, ownerId, sessionId, "private"),
        codeChannelPlaces(db, ownerId, sessionId),
      ]);
      return [...asked, ...moved];
    },
    publicChannels: (ownerId, sessionId) =>
      sessionChannels(db, ownerId, sessionId, "public"),
    codeChannels: (ownerId, sessionId) =>
      codeChannelPlaces(db, ownerId, sessionId, "any"),

    guestsAlone: (ownerId, sessionId) => guestsAlone(db, ownerId, sessionId),

    requestAskedOnlyBy: (...request) => requestAskedOnlyBy(db, ...request),

    async requestKind(ownerId, sessionId, requestId) {
      return UUID.test(sessionId)
        ? kindOfRequest(db, ownerId, sessionId, requestId)
        : null;
    },

    requestPlace(ownerId, sessionId, requestId) {
      return requestPlace(
        db,
        (owner, session) => this.privateChannels(owner, session),
        ownerId,
        sessionId,
        requestId,
      );
    },

    turnPlace(sessionId, attemptId, turnId) {
      return turnPlace(
        db,
        (owner, session) => this.privateChannels(owner, session),
        sessionId,
        attemptId,
        turnId,
      );
    },

    approverCandidatePages: (workspaceId, agentId, requesterUserId) =>
      approverCandidatePages(db, workspaceId, agentId, requesterUserId),

    async originOf(ownerId, sessionId) {
      if (!UUID.test(sessionId)) return null;
      const [row] = await db
        .select({
          creatorUserId: sessions.createdByUserId,
          creatorApiKeyId: sessions.createdByApiKeyId,
        })
        .from(sessions)
        .where(
          and(
            eq(sessions.id, sessionId.toLowerCase()),
            eq(sessions.ownerId, ownerId),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    get(ownerId, sessionId) {
      if (!UUID.test(sessionId)) return Promise.resolve(null);
      // The row and its targets are two reads; one snapshot keeps a change
      // committed between them from mixing two shares.
      return db.transaction(
        (tx) => readShare(tx, ownerId, sessionId.toLowerCase()),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    accessOf: (...asked) => sessionAccessOf(db, ...asked),
    set: (input) => setShare(db, input),

    async listForAdmin(ownerId, limit) {
      const rows = await db
        .select({
          sessionId: sessions.id,
          createdByUserId: sessions.createdByUserId,
          createdByApiKeyId: sessions.createdByApiKeyId,
          agentReleaseId: sessions.agentReleaseId,
          status: sessions.status,
          admissionState: sessions.admissionState,
          scope: sql<string>`${shareScope}`,
          revision: sessionShares.revision,
          createdAt: sessions.createdAt,
          takeoverRequiredAt: sessions.takeoverRequiredAt,
        })
        .from(sessions)
        .leftJoin(sessionShares, eq(sessionShares.sessionId, sessions.id))
        .where(
          and(
            eq(sessions.ownerId, ownerId),
            not(sessionHiddenByAdmin(sessions.id)),
          ),
        )
        .orderBy(desc(sessions.createdAt), desc(sessions.id))
        .limit(limit);
      return rows.map(({ scope, revision, ...row }) => ({
        ...row,
        shareScope: (revision !== null && revision > 0
          ? scope
          : "workspace") as SessionShareScope,
      }));
    },

    async auditTargets(input) {
      return auditTargetsPage(db, input);
    },
  };
}

type AuditTargetRow = {
  /** The topic's, the session's, or the conversation's for the rest of it. */
  row_id: string;
  id: string;
  topic_id: ConversationTopicId | null;
  at: string;
  hidden_at: Date | string | null;
  agent_id: string | null;
  conversation_kind: ConversationKind | null;
  turn_count: number;
  status: SessionStatus;
  share_scope: SessionShareScope;
  frozen: boolean;
};

// Conversations, a row for each thread or topic and one for what is in none,
// and sessions, paged as one list on (last activity, row id). A session
// branch row has no conversation_kind.
async function auditTargetsPage(
  db: Database,
  input: Parameters<SessionShareStore["auditTargets"]>[0],
): Promise<ListAuditTargetsResponse> {
  const cursor =
    input.cursor === undefined ? null : decodeAuditTargetCursor(input.cursor);
  const seen = sessionVisibleTo(db, input.viewer);
  const rows = rowsOf<AuditTargetRow>(
    await db
      .execute(sql`
        SELECT t.row_id, t.id, t.topic_id,
          to_char(t.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
          ${auditRowHiddenAt} AS hidden_at,
          t.agent_id, t.conversation_kind, t.turn_count, t.status,
          t.share_scope, t.frozen
        FROM (
          SELECT coalesce(n.topic_id, c.id) AS row_id, c.id, n.topic_id,
            n.last_at AS at, c.agent_id,
            c.kind AS conversation_kind, n.turn_count, NULL::text AS status,
            NULL::text AS share_scope, false AS frozen
          FROM ${conversations} c
          CROSS JOIN LATERAL (
            SELECT ct.topic_id, count(*)::int AS turn_count,
              max(ct.created_at) AS last_at,
              bool_or(ct.requester_kind = 'user'
                AND ct.requester_id = ${input.userId}) AS asked
            FROM ${conversationTurns} ct
            WHERE ct.conversation_id = c.id AND ct.agent_id = c.agent_id
              AND ${listedTurns(input.workspaceId)}
            GROUP BY ct.topic_id
          ) n
          WHERE c.workspace_id = ${input.workspaceId}::uuid AND (
            c.person_user_id = ${input.userId}::uuid
            OR (c.kind = 'channel' AND n.asked
              AND ${channelKindOf(sql`c`)} IS DISTINCT FROM 'public_channel')
          )
          UNION ALL
          SELECT ${sessions.id}, ${sessions.id}, NULL::uuid,
            coalesce(${sessions.lastTurnAt}, ${sessions.createdAt}),
            (SELECT ${agentReleases.agentId} FROM ${agentReleases}
              WHERE ${agentReleases.id} = ${sessions.agentReleaseId}),
            NULL, 0, ${sessions.status}::text,
            ${readScope(sql`${sessions}`, sql` AND osh.revision > 0`)},
            ${sessions.takeoverRequiredAt} IS NOT NULL
          FROM ${sessions}
          WHERE ${sessions.ownerId} = ${input.ownerId}
            AND ${sessions.createdByUserId} = ${input.userId}::uuid
            AND NOT ${sessionCleanupHid(sessions.id)}
            -- One an owner hid is read here alone, whoever could see it.
            AND (${sessions.takeoverRequiredAt} IS NOT NULL OR ${seen} IS NOT TRUE
              OR ${sessionHiddenByAdmin(sessions.id)})
        ) t
        ${cursor ? sql`WHERE (t.at, t.row_id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``}
        ORDER BY t.at DESC, t.row_id DESC
        LIMIT ${input.limit + 1}`)
      .catch(rethrowCursorCastError),
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => {
      const shared = {
        id: row.id,
        last_activity_at: row.at,
        hidden_at:
          row.hidden_at === null ? null : new Date(row.hidden_at).toISOString(),
      };
      return row.conversation_kind === null
        ? {
            ...shared,
            kind: "session" as const,
            agent_id: row.agent_id,
            status: row.status,
            share_scope: row.share_scope,
            frozen: row.frozen,
          }
        : {
            ...shared,
            kind: "conversation" as const,
            topic_id: row.topic_id,
            conversation_kind: row.conversation_kind,
            agent_id: row.agent_id as string,
            turn_count: row.turn_count,
          };
    }),
    next_cursor:
      rows.length > input.limit && last
        ? encodeAuditTargetCursor({ at: last.at, id: last.row_id })
        : null,
  };
}

type PlaceRow = {
  ownerId: string;
  sessionId: string;
  workspaceId: string | null;
  shareScope: SessionShareScope;
  handed: boolean;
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
  carriesRoutine: boolean;
  causeUserId: string | null;
};

const sessionKey = alias(apiKeys, "session_key");
const turnKey = alias(apiKeys, "turn_key");
const rootKey = alias(apiKeys, "root_key");

// `turnRowId` adds the turn's row id, and `requestIds` which of those
// requests it asked; the other reads' statements stay as they were.
function placeQuery(
  db: Database,
  where: SQL,
  turnRowId = false,
  requestIds?: string[],
) {
  return db
    .select({
      ownerId: sessions.ownerId,
      sessionId: sessions.id,
      ...(turnRowId ? { turnRowId: turns.id } : {}),
      ...(requestIds === undefined
        ? {}
        : {
            requestIds: sql<string[]>`ARRAY(
              SELECT asked.request_id FROM ${pendingRequests} asked
              WHERE asked.session_id = ${turns.sessionId}
                AND asked.turn_id = ${turns.id}
                AND asked.request_id = ANY(${sql.param(requestIds)}::text[]))`,
          }),
      workspaceId: sessions.workspaceId,
      shareScope: sql<SessionShareScope>`${shareScope}`,
      handed: sql<boolean>`(${sessions.handedByAgentId} IS NOT NULL)`,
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
      carriesRoutine: sql<boolean>`${turnCarriesRoutine(
        sql`${turns.sessionId}`,
        sql`${turns.sequence}`,
        sql`${agentReleases.agentId}`,
      )}`,
      // The person whose word the agent's own turn carries on, if the last
      // input before it was a person's.
      causeUserId: sql<string | null>`(
        SELECT CASE WHEN last_input.requester_kind = 'user'
          THEN last_input.requester_id END
        FROM ${turns} last_input
        WHERE last_input.session_id = ${turns.sessionId}
          AND last_input.sequence <= ${turns.sequence}
          AND last_input.requester_kind IS DISTINCT FROM 'agent'
        ORDER BY last_input.sequence DESC LIMIT 1)`,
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
      sql`${turns.requesterAuth}->>'method' IN ('push_decision', 'wait')
        AND ${turns.requesterAuth}->'root'->>'requester_kind' = 'api_key'
        AND ${rootKey.id}::text = ${turns.requesterAuth}->'root'->>'requester_id'`,
    )
    .leftJoin(
      conversations,
      eq(conversations.id, sessions.parentConversationId),
    )
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(where);
}

const placeRows = (db: Database, where: SQL) => placeQuery(db, where).limit(1);

/** The place and its people as the approver table reads them, channels aside. */
function placeRead(row: PlaceRow): Omit<RequestPlace, "channels"> {
  const place = approvalPlaceOf(row);
  return {
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    place,
    requesterUserId: requesterOfPlace(row),
    ...(place === "private_session" && { holderUserId: row.creatorUserId }),
  };
}

async function placeOf(
  row: PlaceRow | undefined,
  channels: (
    ownerId: string,
    sessionId: string,
  ) => Promise<PrivateChannelPlace[]>,
): Promise<RequestPlace | null> {
  if (row === undefined) return null;
  const at = placeRead(row);
  return {
    ...at,
    channels: channelsToAnswer(
      at.place,
      await channels(row.ownerId, row.sessionId),
    ),
  };
}

/**
 * Of a session's private `channels`, those the approver table asks about at
 * `place`: a private channel's, and wherever its work went to a code channel.
 */
export const channelsToAnswer = <T extends PrivateChannelPlace>(
  place: ApprovalPlace,
  channels: readonly T[],
): readonly T[] =>
  place === "private_channel" ||
  channels.some((channel) => channel.openedFromChannelId !== undefined)
    ? channels
    : [];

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
  return placeOf(
    await placeOfRequest(db, ownerId, sessionId.toLowerCase(), requestId),
    channels,
  );
}

const placeOfRequest = readEach(
  async (
    db,
    asked: [ownerId: string, sessionId: string, requestId: string][],
  ): Promise<(PlaceRow | undefined)[]> => {
    const requestIds = asked.map(([, , request]) => request);
    const rows = await placeQuery(
      db,
      sql`${turns.id} IN (SELECT ${pendingRequests.turnId} FROM ${pendingRequests}
        WHERE (${pendingRequests.sessionId}, ${pendingRequests.requestId}) IN (
          SELECT * FROM unnest(
            ${sql.param(asked.map(([, session]) => session))}::uuid[],
            ${sql.param(requestIds)}::text[])))`,
      false,
      requestIds,
    );
    return asked.map(([ownerId, sessionId, requestId]) =>
      rows.find(
        (row) =>
          row.ownerId === ownerId &&
          row.sessionId === sessionId &&
          row.requestIds?.includes(requestId),
      ),
    );
  },
);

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

/** The place of stored turn `turnRowId`, whichever attempt ran it, if any. */
export async function turnRowPlace(
  db: Database,
  channels: (
    ownerId: string,
    sessionId: string,
  ) => Promise<PrivateChannelPlace[]>,
  turnRowId: number,
): Promise<RequestPlace | null> {
  const [row] = await placeRows(db, eq(turns.id, turnRowId));
  return placeOf(row, channels);
}

/**
 * The places of every turn `where` picks (given the turn row's id), in one
 * read, each with its session. No private channel's list is read: its
 * members are Slack's to say, so a judgement of who may answer there finds
 * no one.
 */
export async function turnPlacesWithoutChannels(
  db: Database,
  where: (turnRowId: SQL) => SQL,
): Promise<(RequestPlace & { sessionId: string; turnRowId: number })[]> {
  return (await placeQuery(db, where(sql`${turns.id}`), true)).map((row) => ({
    sessionId: row.sessionId,
    turnRowId: row.turnRowId as number,
    ...placeRead(row),
    channels: [],
  }));
}
