import { createHash } from "node:crypto";
import type { MemoryFileState } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memoryDocuments, memoryRevisions } from "../schema.ts";

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * One agent's folder changes one at a time: a harvest, and a person's revert,
 * release or purge. A harvest takes its sources' mark locks before this one.
 */
export async function lockFolder(tx: Database, agentId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('memory_folder'), hashtext(${agentId}))`,
  );
}

export type FolderRow = {
  id: string;
  path: string;
  state: MemoryFileState;
  currentRevision: number | null;
  bodySha256: string | null;
  bytes: number | null;
  sources: unknown;
  lastRevision: number;
};

export async function folderRows(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<FolderRow[]> {
  const rows = await tx
    .select({
      id: memoryDocuments.id,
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
    .where(
      and(
        eq(memoryDocuments.workspaceId, workspaceId),
        eq(memoryDocuments.agentId, agentId),
        eq(memoryDocuments.scope, "agent"),
      ),
    );
  return rows.map((row) => ({
    ...row,
    path: row.path as string,
    state: row.state as MemoryFileState,
    lastRevision: Number(row.lastRevision),
    bytes: row.bytes === null ? null : Number(row.bytes),
  }));
}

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
