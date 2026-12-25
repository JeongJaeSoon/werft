import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agents,
  memberTeamMembers,
  memberTeams,
  memoryFolders,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { insideAgent, liveMember, workspaceManager } from "./administers.ts";
import { uuidIn, uuidOrNull } from "./conversation-visibility.ts";

/** Who asks, as a session's viewer is known. */
type Viewer = {
  userId: string | null;
  apiKeyId: string | null;
  keyAgentId?: string | null;
};

/**
 * Whether `viewer` is one of those the managing team's or a person's folder
 * `folder` is for, as it stands now. A team's: its members and the
 * workspace's admins, and while it manages the agent those inside the agent.
 * After that it is locked: nobody of the next team is one of them. No key is,
 * but for the agent's own of the team that manages it.
 */
const heldFor = (db: Database, viewer: Viewer, folder: SQL): SQL => {
  const userId = uuidOrNull(viewer.userId);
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
    WHEN 'team' THEN ${workspaceManager(db, workspaceId, userId)}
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
 * Those of the sessions that were ever handed a team's or a person's folder
 * that `viewer` is not among the readers of, themselves or in a session they
 * were forked from: the transcript holds what was in it, and an answer to them
 * could tell it. They read such a session and do nothing in it, whatever its
 * share lets them; whoever holds it goes on.
 */
export async function sessionsOnlyViewedBy(
  db: Database,
  sessionIds: readonly string[],
  viewer: Viewer,
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const userId = uuidOrNull(viewer.userId);
  const apiKeyId = uuidOrNull(viewer.apiKeyId);
  const holds =
    userId !== null
      ? sql`s.created_by_user_id = ${userId}::uuid`
      : apiKeyId !== null
        ? sql`(s.created_by_user_id IS NULL AND s.created_by_api_key_id = ${apiKeyId}::uuid)`
        : sql`false`;
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      WITH RECURSIVE source(root, id) AS (
        SELECT s.id, s.id FROM sessions s
        WHERE ${uuidIn(sql`s.id`, sessionIds)} AND (${holds}) IS NOT TRUE
        UNION
        SELECT source.root, s.forked_from_session_id
        FROM source JOIN sessions s ON s.id = source.id
        WHERE s.forked_from_session_id IS NOT NULL
      )
      SELECT DISTINCT source.root AS id FROM source
      JOIN turns ht ON ht.session_id = source.id
      JOIN ${memoryFolders} mf ON mf.id = ANY(ht.memory_folder_ids)
      WHERE mf.kind IN ('team', 'person')
        AND (${heldFor(db, viewer, sql`mf`)}) IS NOT TRUE`),
  );
  return new Set(rows.map(({ id }) => id));
}
