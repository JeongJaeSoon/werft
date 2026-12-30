import { createHash } from "node:crypto";
import type { MemoryFileState } from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { folderOfFile } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { memoryDocuments, memoryRevisions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * What a file refused for a folder is kept under: its body's hash takes the
 * folder in, so that the same file refused for two folders is two refusals.
 */
export const refusalKey = (folderId: string, bodySha256: string) =>
  sha256(`${folderId}:${bodySha256}`);

/** What is kept of a line a person deleted from a file (`memoryLineTexts`). */
export const removedLineKey = (documentId: string, text: string) =>
  sha256(`${documentId}:${text}`);

/** `refusalKey` of the columns of a query. */
export const refusalKeySql = (folderId: SQL, bodySha256: SQL) =>
  sql`encode(sha256(convert_to(${folderId}::text || ':' || ${bodySha256}, 'UTF8')), 'hex')`;

/**
 * One agent's folders change one at a time: a harvest, and a person's revert,
 * release or purge. A harvest takes its sources' mark locks before this one.
 */
export async function lockFolder(tx: Database, agentId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('memory_folder'), hashtext(${agentId}))`,
  );
}

/**
 * `lockFolder` for a write that names files anew: false when the agent is
 * deleted, whose deletion took all of them under the same lock.
 */
export async function lockFolderOfLive(
  tx: Database,
  agentId: string,
): Promise<boolean> {
  await lockFolder(tx, agentId);
  const live = await tx.execute(
    sql`SELECT 1 FROM agents WHERE id = ${agentId}::uuid AND deleted_at IS NULL`,
  );
  return rowsOf(live).length > 0;
}

/** `lockFolderOfLive` of a session's agent. Before the session is locked. */
export async function lockFolderOfSession(
  tx: Database,
  sessionId: SQL | string,
): Promise<boolean> {
  const [of] = rowsOf<{ agent_id: string }>(
    await tx.execute(sql`SELECT r.agent_id FROM sessions s
      JOIN agent_releases r ON r.id = s.agent_release_id
      WHERE s.id = ${sessionId}`),
  );
  return of !== undefined && (await lockFolderOfLive(tx, of.agent_id));
}

export const folderOfDocument = () => folderOfFile(sql`${memoryDocuments}`);

/** The files of an agent's memory, in a folder or in none. */
export const agentFiles = (workspaceId: string, agentId: string) =>
  and(
    eq(memoryDocuments.workspaceId, workspaceId),
    eq(memoryDocuments.agentId, agentId),
    inArray(memoryDocuments.scope, ["agent", "folder"]),
  );

export type FolderRow = {
  id: string;
  folderId: string | null;
  path: string;
  state: MemoryFileState;
  currentRevision: number | null;
  bodySha256: string | null;
  bytes: number | null;
  sources: unknown;
  lastRevision: number;
};

/** The agent's files, of `where` when given. */
export async function folderRows(
  tx: Database,
  workspaceId: string,
  agentId: string,
  where?: SQL,
): Promise<FolderRow[]> {
  const rows = await tx
    .select({
      id: memoryDocuments.id,
      folderId: folderOfDocument(),
      path: memoryDocuments.path,
      state: memoryDocuments.state,
      currentRevision: memoryDocuments.currentRevision,
      bodySha256: memoryRevisions.bodySha256,
      bytes: sql<number | null>`octet_length(${memoryRevisions.body})`,
      sources: memoryRevisions.sources,
      lastRevision: sql<number>`(SELECT coalesce(max(x.revision), 0) FROM ${memoryRevisions} x WHERE x.document_id = ${memoryDocuments.id})`,
    })
    .from(memoryDocuments)
    .leftJoin(
      memoryRevisions,
      and(
        eq(memoryRevisions.documentId, memoryDocuments.id),
        eq(memoryRevisions.revision, memoryDocuments.currentRevision),
      ),
    )
    .where(and(agentFiles(workspaceId, agentId), where));
  return rows.map((row) => ({
    ...row,
    path: row.path as string,
    state: row.state as MemoryFileState,
    lastRevision: Number(row.lastRevision),
    bytes: row.bytes === null ? null : Number(row.bytes),
  }));
}

/**
 * The files of one folder, for a harvest to write. A file that was put in it
 * and written since by a release that knows no folders is let go of first: it
 * would hold its path in a folder it is not in.
 */
export async function folderForWriting(
  tx: Database,
  workspaceId: string,
  agentId: string,
  folderId: string,
): Promise<FolderRow[]> {
  await tx
    .update(memoryDocuments)
    .set({ folderId: null, sortedRevision: null })
    .where(
      and(
        eq(memoryDocuments.folderId, folderId),
        sql`${folderOfDocument()} IS NULL`,
      ),
    );
  return folderRows(
    tx,
    workspaceId,
    agentId,
    eq(memoryDocuments.folderId, folderId),
  );
}

/**
 * The other one of the folder's files that has the name. One that is held or
 * was deleted by a session is shown to nobody there, so it keeps no name.
 */
export const nameHolder = (
  folder: readonly FolderRow[],
  file: Pick<FolderRow, "id" | "path">,
): FolderRow | undefined =>
  folder.find(
    ({ id, path, state }) =>
      state === "active" && path === file.path && id !== file.id,
  );

const SHOWN_LAST = ["absent", "deleted", "quarantined", "active"] as const;

/** One folder's files by name: the one shown there before any that is not. */
export const filesByPath = (
  folder: readonly FolderRow[],
): Map<string, FolderRow> =>
  new Map(
    [...folder]
      .sort(
        (a, b) =>
          SHOWN_LAST.indexOf(a.state) - SHOWN_LAST.indexOf(b.state) ||
          (a.id < b.id ? -1 : 1),
      )
      .map((file) => [file.path, file]),
  );

/**
 * What keeps a file in its folder when a release that knows folders gives it
 * a revision: one from before them is a folder's own file from then on.
 */
export const staysIn = (doc: Pick<FolderRow, "folderId"> | undefined) =>
  doc === undefined || doc.folderId === null
    ? {}
    : { scope: "folder" as const, sortedRevision: null };

export async function revisionText(
  tx: Database,
  documentId: string,
  revision: number,
): Promise<{ body: string; erased: boolean } | null> {
  const [row] = await tx
    .select({ body: memoryRevisions.body, erasedAt: memoryRevisions.erasedAt })
    .from(memoryRevisions)
    .where(
      and(
        eq(memoryRevisions.documentId, documentId),
        eq(memoryRevisions.revision, revision),
      ),
    );
  return row === undefined
    ? null
    : { body: row.body, erased: row.erasedAt !== null };
}

/** A revision's text; null for none, and for one a person erased. */
export async function revisionBody(
  tx: Database,
  documentId: string,
  revision: number,
): Promise<string | null> {
  const text = await revisionText(tx, documentId, revision);
  return text === null || text.erased ? null : text.body;
}
