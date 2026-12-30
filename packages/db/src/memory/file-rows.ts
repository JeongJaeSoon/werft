import type {
  MemoryChannel,
  MemoryDocumentId,
  MemoryFileSummary,
  MemoryFolderKind,
} from "@werft-ai/contracts";
import { type MemoryFileReader, memoryFrontMatter } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { folderOfFile, memoryFileReadBy } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { shownRows } from "./line-sessions.ts";

/** A file as it stands, with the folder it is in; null for none. */
export type FileRow = {
  id: MemoryDocumentId;
  path: string;
  scope: "agent" | "folder";
  folder_id: string | null;
  revision: number;
  /** Past `revision` when one was held apart since. */
  last_revision: number;
  body_sha256: string;
  body: string;
  first_written_at: string;
  written_at: string;
};

/** A file's row with the hidden sessions whose lines its text is without. */
export type ShownRow = FileRow & { leftOut: ReadonlySet<string> };

/** As much of a body as its front matter is looked for in. */
const HEAD_LENGTH = 8_192;

const isoSql = (at: SQL) =>
  sql`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * The agent's files that the reader may read, newest first, without the lines
 * of hidden sessions. Every read and every change of a memory file by a person
 * starts here. `body` is the whole text's in a file with lines left out.
 */
export async function filesReadBy(
  db: Database,
  reader: MemoryFileReader,
  {
    where = sql``,
    body = sql`left(v.body, ${HEAD_LENGTH}::int)`,
  }: { where?: SQL; body?: SQL } = {},
): Promise<ShownRow[]> {
  const rows = rowsOf<FileRow>(
    await db.execute(sql`
      SELECT d.id, d.path, d.scope, ${folderOfFile(sql`d`)} AS folder_id,
        v.revision, v.body_sha256, ${body} AS body,
        (SELECT max(l.revision) FROM memory_revisions l
          WHERE l.document_id = d.id) AS last_revision,
        ${isoSql(sql`d.created_at`)} AS first_written_at,
        ${isoSql(sql`v.created_at`)} AS written_at
      FROM memory_documents d
      JOIN memory_revisions v
        ON v.document_id = d.id AND v.revision = d.current_revision
      WHERE d.workspace_id = ${reader.workspaceId}::uuid
        AND d.agent_id = ${reader.agentId}::uuid
        AND d.scope IN ('agent', 'folder') AND d.state = 'active'
        AND v.scan_status = 'clean'
        AND ${memoryFileReadBy(db, reader, sql`d`)}
        ${where}
      ORDER BY v.created_at DESC, d.path`),
  );
  return shownRows(
    db,
    reader.agentId,
    rows.map((row) => ({
      ...row,
      revision: Number(row.revision),
      last_revision: Number(row.last_revision),
    })),
  );
}

export const inNoFolder = sql`AND ${folderOfFile(sql`d`)} IS NULL`;
export const inFolder = sql`AND ${folderOfFile(sql`d`)} IS NOT NULL`;
export const isFile = (documentId: string) =>
  sql`AND d.id = ${documentId}::uuid`;

/**
 * The file as it was shown, or why it is not. Its folder's lock is held. The
 * same revision with other text (`text_sha256`) had lines hidden or shown
 * since.
 */
export async function fileShown(
  tx: Database,
  reader: MemoryFileReader,
  file: {
    document_id: string;
    revision: number;
    text_sha256?: string | undefined;
  },
  body?: SQL,
): Promise<ShownRow | "changed" | "not_found"> {
  const [row] = await filesReadBy(tx, reader, {
    where: isFile(file.document_id),
    ...(body === undefined ? {} : { body }),
  });
  if (row === undefined) return "not_found";
  return row.revision === file.revision &&
    (file.text_sha256 === undefined || file.text_sha256 === row.body_sha256)
    ? row
    : "changed";
}

export const summaryOf = (row: FileRow): MemoryFileSummary => ({
  document_id: row.id,
  path: row.path,
  revision: row.revision,
  name: memoryFrontMatter(row.body, "name"),
  description: memoryFrontMatter(row.body, "description"),
  first_written_at: row.first_written_at,
  written_at: row.written_at,
});

/** A folder's row with the names of whose it is. */
export type FolderOf = {
  id: string;
  kind: MemoryFolderKind;
  team_id: string | null;
  team_name: string | null;
  user_id: string | null;
  slack_team_id: string | null;
  channel_id: string | null;
  channel_name: string | null;
};

/** `FolderOf` of the memory_folders row `f` of a query. */
export const FOLDER_COLUMNS = sql`f.id, f.kind, f.team_id, f.user_id,
  f.slack_team_id, f.channel_id,
  (SELECT t.name FROM member_teams t WHERE t.id = f.team_id) AS team_name,
  (SELECT c.channel_name FROM conversations c
    WHERE c.agent_id = f.agent_id AND c.kind = 'channel'
      AND c.team_id = f.slack_team_id AND c.channel_id = f.channel_id
    LIMIT 1) AS channel_name`;

export const teamOf = (folder: FolderOf) =>
  folder.team_id === null
    ? null
    : { id: folder.team_id, name: folder.team_name ?? "" };

export const channelOf = (folder: FolderOf): MemoryChannel | null =>
  folder.slack_team_id === null || folder.channel_id === null
    ? null
    : {
        slack_team_id: folder.slack_team_id,
        channel_id: folder.channel_id,
        name: folder.channel_name,
      };
