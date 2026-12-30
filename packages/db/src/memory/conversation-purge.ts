import {
  hidesMemoryLine,
  type MemoryLine,
  memoryBodyOf,
  memoryLineTexts,
  withoutMemoryLines,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { uuidIn } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  memoryDocuments,
  memoryLineSessions,
  memoryRevisions,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type FolderRow,
  folderRows,
  lockFolder,
  removedLineKey,
  sha256,
  staysIn,
} from "./folder.ts";
import {
  fillLineSessions,
  linesOf,
  saveLineSessions,
} from "./line-sessions.ts";

/**
 * Deletes from the agents' memory every line the sessions wrote or changed,
 * whoever changed it since, for a deletion of their conversation. Any other
 * line of those files stays, and a file nothing is left of goes. Done again,
 * it finds only what was written since.
 */
export async function deleteMemoryOf(
  tx: Database,
  workspaceId: string,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  const agents = rowsOf<{ agent_id: string }>(
    await tx.execute(sql`
      SELECT DISTINCT ${agentIdOfRelease(sql`s.agent_release_id`)}::text AS agent_id
      FROM sessions s
      WHERE ${uuidIn(sql`s.id`, sessionIds)} AND s.agent_release_id IS NOT NULL
      ORDER BY agent_id`),
  );
  for (const { agent_id: agentId } of agents) {
    await lockFolder(tx, agentId);
    await fillLineSessions(tx, agentId);
    const theirs = await folderRows(
      tx,
      workspaceId,
      agentId,
      sql`(EXISTS (SELECT 1 FROM memory_line_sessions l
          WHERE l.document_id = ${memoryDocuments.id}
            AND l.sessions && ${`{${sessionIds.join(",")}}`}::uuid[])
        OR EXISTS (SELECT 1 FROM memory_revisions r
          WHERE r.document_id = ${memoryDocuments.id} AND r.erased_at IS NULL
            AND ${uuidIn(sql`r.author_session_id`, sessionIds)}))`,
    );
    for (const doc of theirs) {
      await deleteLinesOf(tx, agentId, doc, new Set(sessionIds));
    }
  }
}

async function deleteLinesOf(
  tx: Database,
  agentId: string,
  doc: FolderRow,
  sessions: ReadonlySet<string>,
): Promise<void> {
  const revisions = await tx
    .select({
      documentId: memoryRevisions.documentId,
      revision: memoryRevisions.revision,
      title: memoryRevisions.title,
      body: memoryRevisions.body,
      unmerged: memoryRevisions.unmerged,
      author: memoryRevisions.authorSessionId,
      sources: memoryRevisions.sources,
    })
    .from(memoryRevisions)
    .where(
      and(
        eq(memoryRevisions.documentId, doc.id),
        isNull(memoryRevisions.erasedAt),
      ),
    );
  const lines = await linesOf(tx, agentId, revisions);
  const theirs = revisions.flatMap((row, at) => {
    const of = lines[at] as MemoryLine[];
    const wrote = row.author !== null && sessions.has(row.author);
    return wrote || hidesMemoryLine(of, sessions)
      ? [{ ...row, of, wrote }]
      : [];
  });
  if (theirs.length === 0) return;
  const at = revisions.findIndex((row) => row.revision === doc.currentRevision);
  const current = revisions[at];
  const left =
    current === undefined
      ? null
      : withoutMemoryLines(lines[at] as MemoryLine[], sessions);
  if (left === null) {
    if (theirs.length === revisions.length) {
      await tx.delete(memoryDocuments).where(eq(memoryDocuments.id, doc.id));
      return;
    }
    if (current !== undefined) {
      // What another session was held back with stays to be looked at.
      await tx
        .update(memoryDocuments)
        .set({ state: "deleted" })
        .where(eq(memoryDocuments.id, doc.id));
    }
  } else if (current !== undefined) {
    const body = memoryBodyOf(left);
    const stays = memoryLineTexts(body);
    // A session that was handed one of the lines does not write it back.
    const gone = new Set(
      theirs.flatMap(({ of, wrote, unmerged }) => [
        ...of.flatMap((line) =>
          hidesMemoryLine([line], sessions)
            ? [...memoryLineTexts(line.text)]
            : [],
        ),
        ...(wrote ? memoryLineTexts((unmerged ?? []).join("\n")) : []),
      ]),
    );
    const revision = doc.lastRevision + 1;
    await tx.insert(memoryRevisions).values({
      documentId: doc.id,
      revision,
      title: current.title,
      body,
      bodySha256: sha256(body),
      scanStatus: "clean",
      authorSystem: true,
      sources: current.sources,
      removed: {
        parts: 1,
        lines: [...gone].flatMap((text) =>
          stays.has(text) ? [] : [removedLineKey(doc.id, text)],
        ),
      },
      adoptedAt: new Date(),
    });
    await saveLineSessions(tx, [{ documentId: doc.id, revision, lines: left }]);
    await tx
      .update(memoryDocuments)
      .set({ ...staysIn(doc), currentRevision: revision })
      .where(eq(memoryDocuments.id, doc.id));
  }
  const erased = theirs.map(({ revision }) => revision);
  await tx
    .update(memoryRevisions)
    .set({ body: "", unmerged: null, erasedAt: sql`now()` })
    .where(
      and(
        eq(memoryRevisions.documentId, doc.id),
        inArray(memoryRevisions.revision, erased),
      ),
    );
  await tx
    .delete(memoryLineSessions)
    .where(
      and(
        eq(memoryLineSessions.documentId, doc.id),
        inArray(memoryLineSessions.revision, erased),
      ),
    );
}
