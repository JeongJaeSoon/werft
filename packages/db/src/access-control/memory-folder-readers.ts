import {
  type SessionShareAccess,
  SLACK_MEMBER_CACHE_TTL_MS,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  memberTeamMembers,
  memberTeams,
  memoryFolders,
  users,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { uuidIn, uuidOrNull } from "./conversation-visibility.ts";
import {
  agentUsable,
  insideAgent,
  liveMember,
  workspaceAdmin,
} from "./relations.ts";
import { sharedToView } from "./share-view-only.ts";

/** Who asks, as a session's viewer is known; a person may be a column. */
type Viewer = {
  userId: string | SQL | null;
  apiKeyId: string | null;
  keyAgentId?: string | null;
};

/**
 * Whether `viewer` is one of those the managing team's or a person's folder
 * `folder` is for, as it stands now. A team's: its members and the
 * workspace's owners, and while it manages the agent those inside the agent.
 * After that it is locked: nobody of the next team is one of them. No key is,
 * but for the agent's own of the team that manages it.
 */
const heldFor = (db: Database, viewer: Viewer, folder: SQL): SQL => {
  const { userId: person } = viewer;
  const userId =
    typeof person === "string" || person === null ? uuidOrNull(person) : person;
  const managing = sql`EXISTS (SELECT 1 FROM ${agents} fa WHERE fa.id = ${folder}.agent_id AND fa.managing_team_id = ${folder}.team_id)`;
  if (userId === null) {
    const keyAgentId = uuidOrNull(viewer.keyAgentId ?? null);
    return keyAgentId === null
      ? sql`false`
      : sql`(${folder}.kind = 'team' AND ${folder}.agent_id = ${keyAgentId}::uuid AND ${managing})`;
  }
  const workspaceId = sql`${folder}.workspace_id`;
  return sql`(CASE ${folder}.kind
    WHEN 'person' THEN ${folder}.user_id = ${userId}::uuid
    WHEN 'team' THEN ${workspaceAdmin(db, workspaceId, userId)}
      OR (${managing} AND ${insideAgent(db, workspaceId, userId, sql`${folder}.agent_id`)})
      OR (${liveMember(db, workspaceId, userId)} AND EXISTS (SELECT 1 FROM ${memberTeams} ft
        JOIN ${memberTeamMembers} fm ON fm.team_id = ft.id AND fm.removed_at IS NULL
        WHERE ft.id = ${folder}.team_id AND ft.archived_at IS NULL AND fm.user_id = ${userId}::uuid))
    ELSE false END)`;
};

/**
 * Whether `viewer`, who manages the agent, is told of what is in the folder of
 * id `folderId`: everyone's, one they are among the readers of, or that of a
 * private channel they are in now. A file in no folder is its managers' to
 * place, so a null id is told of.
 */
export const memoryFolderToldTo = (
  db: Database,
  viewer: Viewer & { privateChannels?: readonly string[] },
  folderId: SQL,
): SQL => {
  const present =
    viewer.apiKeyId === null ? (viewer.privateChannels ?? []) : [];
  return sql`(${folderId} IS NULL OR EXISTS (SELECT 1 FROM ${memoryFolders} mf
    WHERE mf.id = ${folderId} AND (mf.kind = 'everyone' OR ${heldFor(db, viewer, sql`mf`)}
      OR (mf.kind IN ('channel', 'shared_channel') AND EXISTS (SELECT 1 FROM conversations mc
        WHERE ${uuidIn(sql`mc.id`, present)} AND mc.workspace_id = mf.workspace_id
          AND mc.team_id = mf.slack_team_id AND mc.channel_id = mf.channel_id)))))`;
};

/**
 * Whether a person reads the folder of id `folderId`, and so may change what is
 * in it: one who manages the agent as `memoryFolderToldTo` has it, anyone else
 * their own alone. False for no folder.
 */
export const memoryFolderReadBy = (
  db: Database,
  reader: {
    viewer: Viewer & { privateChannels?: readonly string[] };
    manages: boolean;
  },
  folderId: SQL,
): SQL => {
  const { viewer, manages } = reader;
  if (manages) {
    return sql`(${folderId} IS NOT NULL AND ${memoryFolderToldTo(db, viewer, folderId)})`;
  }
  return viewer.userId === null || viewer.apiKeyId !== null
    ? sql`false`
    : sql`EXISTS (SELECT 1 FROM ${memoryFolders} mf WHERE mf.id = ${folderId}
        AND mf.kind = 'person' AND ${heldFor(db, viewer, sql`mf`)})`;
};

/** The list of who is in the channel of `folder`, as Slack gave it lately. */
const channelList = (folder: SQL): SQL => sql`FROM agent_identities ci
    JOIN slack_installations cs ON cs.id = ci.installation_id
      AND cs.status = 'verified' AND cs.team_id = ${folder}.slack_team_id
    JOIN slack_channel_member_cache cm ON cm.installation_id = cs.id
      AND cm.channel_id = ${folder}.channel_id
      AND cm.fetched_at > statement_timestamp() - make_interval(secs => ${SLACK_MEMBER_CACHE_TTL_MS / 1000})
      AND (cm.invalidated_at IS NULL OR cm.invalidated_at < cm.fetched_at)
    WHERE ci.agent_id = ${folder}.agent_id AND ci.status = 'active'`;

/** Whether who is answered with `folder` can be told now: a channel's may not. */
export const memoryHearersKnown = (folder: SQL): SQL =>
  sql`(${folder}.kind NOT IN ('channel', 'shared_channel') OR EXISTS (SELECT 1 ${channelList(folder)}))`;

/**
 * Whether the member `person` (a users id) is answered with what is in
 * `folder`, a row of memory_folders, as it stands now.
 */
export const hearsMemoryFolder = (
  db: Database,
  person: SQL,
  folder: SQL,
): SQL => sql`(${liveMember(db, sql`${folder}.workspace_id`, person)} AND CASE
    WHEN ${folder}.kind = 'everyone' THEN true
    WHEN ${folder}.kind IN ('channel', 'shared_channel') THEN EXISTS (
      SELECT 1 ${channelList(folder)} AND EXISTS (SELECT 1 FROM linked_accounts cl
        WHERE cl.workspace_id = ${folder}.workspace_id AND cl.user_id = ${person}
          AND cl.provider = 'slack' AND cl.status = 'active'
          AND cl.external_tenant = ${folder}.slack_team_id
          AND cl.external_user_id = ANY(cm.member_ids)))
    ELSE ${heldFor(db, { userId: person, apiKeyId: null }, folder)} END)`;

/**
 * With `SELECT … FROM source` after it, the team's and persons' folders `mf`
 * the sessions were ever handed, themselves or in one they were forked from.
 */
const withSources = (sessionIds: readonly string[]): SQL => sql`
      WITH RECURSIVE source(root, id) AS (
        SELECT s.id, s.id FROM sessions s
        WHERE ${uuidIn(sql`s.id`, sessionIds)}
        UNION
        SELECT source.root, s.forked_from_session_id
        FROM source JOIN sessions s ON s.id = source.id
        WHERE s.forked_from_session_id IS NOT NULL
      )`;
const handedFolders = sql`FROM source
      JOIN turns ht ON ht.session_id = source.id
      JOIN ${memoryFolders} mf ON mf.id = ANY(ht.memory_folder_ids)
      WHERE mf.kind IN ('team', 'person')`;

/**
 * Those of the sessions that were ever handed a team's or a person's folder
 * that `viewer` is not among the readers of now, themselves or in a session
 * they were forked from: the transcript holds what was in it, and an answer to
 * them could tell it. They read such a session and do nothing in it, whatever
 * its share lets them; whoever started it still stops it. With them, those
 * whose share lets `viewer` only read (`sharedToView`).
 */
export async function sessionsOnlyViewedBy(
  db: Database,
  sessionIds: readonly string[],
  viewer: Viewer,
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const shared = sharedToView(sessionIds, viewer);
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`${withSources(sessionIds)}
      SELECT source.root AS id ${handedFolders}
        AND (${heldFor(db, viewer, sql`mf`)}) IS NOT TRUE
      ${shared === null ? sql`GROUP BY 1` : sql`UNION ${shared}`}`),
  );
  return new Set(rows.map(({ id }) => id));
}

/** Whether the viewer is among those who only view the session. */
export const onlyViewed = readEach(
  async (
    db,
    asked: [sessionId: string, viewer: Viewer & { userId: string | null }][],
  ): Promise<boolean[]> => {
    const ids = asked.map(([id]) => id);
    const viewers = new Map(
      asked.map(([, viewer]) => [JSON.stringify(viewer), viewer]),
    );
    const viewed = new Map(
      await Promise.all(
        [...viewers].map(
          async ([key, viewer]) =>
            [key, await sessionsOnlyViewedBy(db, ids, viewer)] as const,
        ),
      ),
    );
    return asked.map(
      ([id, viewer]) => viewed.get(JSON.stringify(viewer))?.has(id) === true,
    );
  },
);

/**
 * What `SessionShareStore.accessOf` answers. A team nobody is in now only
 * views a session that was handed a folder: who joins it may be no reader.
 */
export async function sessionAccessOf(
  db: Database,
  ownerId: string,
  sessionId: string,
  of: { userIds: readonly string[]; teamIds: readonly string[] },
): Promise<SessionShareAccess> {
  const none = { users: [], teams: [], memory_team_ids: [] };
  if (uuidOrNull(sessionId) === null) return none;
  const [session] = rowsOf<{
    workspace_id: string | null;
    agent_id: string | null;
    memory_team_ids: string[];
    held: boolean;
  }>(
    await db.execute(sql`${withSources([sessionId])}
      SELECT s.workspace_id, r.agent_id,
        ARRAY(SELECT DISTINCT mf.team_id ${handedFolders} AND mf.kind = 'team') AS memory_team_ids,
        EXISTS (SELECT 1 ${handedFolders}) AS held
      FROM sessions s LEFT JOIN agent_releases r ON r.id = s.agent_release_id
      WHERE s.id = ${sessionId}::uuid AND s.owner_id = ${ownerId}`),
  );
  if (!session?.workspace_id) return none;
  const { workspace_id: workspaceId, agent_id: agentId } = session;
  const person = sql`named.person`;
  const uses =
    agentId === null
      ? sql`true`
      : agentUsable(
          db,
          workspaceId,
          { userId: person, keyAgentId: null },
          sql`${agentId}::uuid`,
        );
  const rows = rowsOf<{
    user_id: string | null;
    team_id: string | null;
    continues: boolean;
  }>(
    await db.execute(sql`${withSources([sessionId])}, named AS (
        SELECT u.id AS user_id, NULL::uuid AS team_id, u.id AS person
        FROM ${users} u
        WHERE ${uuidIn(sql`u.id`, of.userIds)}
          AND ${liveMember(db, workspaceId, sql`u.id`)}
        UNION ALL
        SELECT NULL, nt.id, nm.user_id FROM ${memberTeams} nt
        LEFT JOIN ${memberTeamMembers} nm ON nm.team_id = nt.id
          AND nm.removed_at IS NULL AND ${liveMember(db, workspaceId, sql`nm.user_id`)}
        WHERE ${uuidIn(sql`nt.id`, of.teamIds)}
          AND nt.workspace_id = ${workspaceId}::uuid AND nt.archived_at IS NULL
      )
      SELECT named.user_id, named.team_id, bool_and(
        CASE WHEN named.person IS NULL THEN ${!session.held}
        ELSE ${uses} AND NOT EXISTS (SELECT 1 ${handedFolders}
          AND (${heldFor(db, { userId: person, apiKeyId: null }, sql`mf`)}) IS NOT TRUE)
        END) AS continues
      FROM named GROUP BY named.user_id, named.team_id
      ORDER BY named.user_id, named.team_id`),
  );
  const access = (continues: boolean) => (continues ? "continue" : "view");
  return {
    users: rows.flatMap(({ user_id, continues }) =>
      user_id === null ? [] : [{ user_id, access: access(continues) }],
    ),
    teams: rows.flatMap(({ team_id, continues }) =>
      team_id === null ? [] : [{ team_id, access: access(continues) }],
    ),
    memory_team_ids: session.memory_team_ids,
  };
}
