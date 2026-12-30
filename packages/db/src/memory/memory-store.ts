import {
  type AgentId,
  type AttemptId,
  MEMORY_BODY_MAX_BYTES,
  type MemoryAccess,
  type MemoryDocumentId,
  requesterKindSchema,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  bodyBytes,
  type DeletionRecords,
  lowestMemoryAccess,
  type MemoryActionResult,
  type MemoryFile,
  type MemoryFileAction,
  type MemoryRefusalListStore,
  type MemoryRevisionErasure,
  type MemoryStore,
  type MemoryTurnReach,
  memoryBodyOf,
  memoryFileMove,
  memoryFolderFull,
  mergeMemoryLines,
} from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { memoryFileToldTo, userDisplayName } from "../access-control/index.ts";
import { memoryLevelsOf } from "../agents/index.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import {
  conversationTurns,
  memoryDocuments,
  memoryMounts,
  memoryRevisions,
} from "../schema.ts";
import {
  conversationMemory,
  markMemoryMounted,
  memoryOfNext,
  memorySessionOf,
  wroteOther,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { handDroppedPaths, recordDroppedPaths } from "./dropped-paths.ts";
import {
  agentFiles,
  type FolderRow,
  folderOfDocument,
  folderRows,
  lockFolder,
  lockFolderOfSession,
  sha256,
  staysIn,
} from "./folder.ts";
import { harvestIn } from "./harvest.ts";
import {
  linesBroughtBack,
  nameKept,
  saveLineSessions,
  shownFiles,
} from "./line-sessions.ts";
import type { MemoryReaders } from "./readers.ts";

/** The document, and the files that share its folder's room. */
async function lockedDocument(tx: Database, input: MemoryFileAction) {
  await lockFolder(tx, input.agentId);
  const all = await folderRows(tx, input.workspaceId, input.agentId);
  const doc = all.find((row) => row.id === input.documentId) ?? null;
  return { rows: all.filter((row) => row.folderId === doc?.folderId), doc };
}

/** Why the text has no room as the file's; null when it has. */
function noRoomFor(rows: readonly FolderRow[], doc: FolderRow, body: string) {
  const bytes = bodyBytes(body);
  return (
    memoryFolderFull(rows, doc, bytes) ??
    (bytes > MEMORY_BODY_MAX_BYTES ? ("folder_size" as const) : null)
  );
}

async function eraserOf(tx: Database, userId: string) {
  const [user] = rowsOf<{ name: string | null }>(
    await tx.execute(
      sql`SELECT ${userDisplayName(sql`${userId}::uuid`)} AS name`,
    ),
  );
  return { id: userId as UserId, name: user?.name ?? "" };
}

/**
 * A person erasing an earlier revision's text: the row's body is emptied and
 * its unmerged lines dropped, so no read, answer sent again or revert finds
 * them, and the revision keeps its number, time and author. Under the
 * folder's lock, so the revision cannot become current meanwhile.
 */
export function eraseMemoryRevision(
  db: Database,
  deletions: DeletionRecords,
  input: Parameters<MemoryRefusalListStore["erase"]>[0],
): Promise<MemoryRevisionErasure> {
  return db.transaction(async (tx) => {
    await lockFolder(tx, input.agentId);
    const [row] = await tx
      .select({
        currentRevision: memoryDocuments.currentRevision,
        erasedAt: memoryRevisions.erasedAt,
        erasedBy: memoryRevisions.erasedBy,
      })
      .from(memoryRevisions)
      .innerJoin(
        memoryDocuments,
        eq(memoryDocuments.id, memoryRevisions.documentId),
      )
      .where(
        and(
          agentFiles(input.workspaceId, input.agentId),
          memoryFileToldTo(tx, input.viewer, sql`${memoryDocuments}`),
          eq(memoryDocuments.id, input.documentId),
          eq(memoryRevisions.revision, input.revision),
        ),
      );
    if (row === undefined) return { outcome: "not_found" };
    if (row.erasedAt !== null) {
      return {
        outcome: "erased",
        erasedAt: row.erasedAt,
        erasedBy:
          row.erasedBy === null ? null : await eraserOf(tx, row.erasedBy),
      };
    }
    if (row.currentRevision === input.revision) return { outcome: "current" };
    const [done] = await tx
      .update(memoryRevisions)
      .set({
        body: "",
        unmerged: null,
        erasedAt: sql`now()`,
        erasedBy: input.erasedBy,
      })
      .where(
        and(
          eq(memoryRevisions.documentId, input.documentId),
          eq(memoryRevisions.revision, input.revision),
        ),
      )
      .returning({ erasedAt: memoryRevisions.erasedAt });
    await writeSucceededReceipt(tx, input.principal, {
      operation: "erase_memory_revision",
      resource: { kind: "agent", id: input.agentId },
      workspaceId: input.workspaceId,
      result: { document_id: input.documentId, revision: input.revision },
    });
    const erasedBy = await eraserOf(tx, input.erasedBy);
    const erasedAt = done?.erasedAt ?? new Date();
    await recordDeletion(tx, deletions, {
      workspace_id: input.workspaceId,
      kind: "revision_erased",
      at: erasedAt,
      items: [
        { document_id: input.documentId, up_to_revision: input.revision },
      ],
    });
    return { outcome: "erased", erasedAt, erasedBy };
  });
}

export const receiptTarget = (
  input: Pick<MemoryFileAction, "agentId" | "workspaceId">,
) => ({
  resource: { kind: "agent", id: input.agentId },
  workspaceId: input.workspaceId,
});

/**
 * Deletes a file with every revision, by a person's word. Its caller holds the
 * folder's lock and records the deletion.
 */
export async function purgeDocument(
  tx: Database,
  input: Pick<MemoryFileAction, "principal" | "agentId" | "workspaceId">,
  doc: { id: string; bodySha256: string | null },
): Promise<string> {
  await tx.delete(memoryDocuments).where(eq(memoryDocuments.id, doc.id));
  return writeSucceededReceipt(tx, input.principal, {
    operation: "purge_memory_file",
    ...receiptTarget(input),
    result: { document_id: doc.id, body_sha256: doc.bodySha256 },
  });
}

/**
 * `turns` reads and writes the conversation turns' rows, which are not
 * memory's: `recordFolders` keeps what a turn read, and `voiceKind` is the
 * widest kind among those whose words it is given. `merge` is how two
 * sessions' versions of one file become one.
 */
export function createMemoryStoreWith(
  db: Database,
  readers: MemoryReaders,
  deletions: DeletionRecords,
  turns: {
    recordFolders: (
      db: Database,
      ...read: Parameters<MemoryStore["recordConversationRead"]>
    ) => Promise<void>;
    voiceKind: (
      db: Database,
      turnId: string,
    ) => Promise<MemoryTurnReach["askerKind"]>;
  },
  merge = mergeMemoryLines,
): MemoryStore {
  async function revisionRow(
    tx: Database,
    documentId: string,
    revision: number,
  ) {
    const [row] = await tx
      .select()
      .from(memoryRevisions)
      .where(
        and(
          eq(memoryRevisions.documentId, documentId),
          eq(memoryRevisions.revision, revision),
        ),
      );
    return row ?? null;
  }

  return {
    async files(folderIds) {
      if (folderIds.length === 0) return [];
      const rows = await db
        .select({
          documentId: memoryDocuments.id,
          agentId: memoryDocuments.agentId,
          folderId: memoryDocuments.folderId,
          path: memoryDocuments.path,
          revision: memoryRevisions.revision,
          bodySha256: memoryRevisions.bodySha256,
          body: memoryRevisions.body,
        })
        .from(memoryDocuments)
        .innerJoin(
          memoryRevisions,
          and(
            eq(memoryRevisions.documentId, memoryDocuments.id),
            eq(memoryRevisions.revision, memoryDocuments.currentRevision),
          ),
        )
        .where(
          and(
            inArray(memoryDocuments.folderId, [...folderIds]),
            isNotNull(folderOfDocument()),
            eq(memoryDocuments.state, "active"),
            eq(memoryRevisions.scanStatus, "clean"),
          ),
        )
        .orderBy(memoryDocuments.path);
      // The folders of one turn are one agent's.
      const agentId = rows[0]?.agentId as string;
      const shown = await shownFiles(
        db,
        agentId,
        rows.map(({ documentId }) => documentId),
        async (ids) =>
          rows.filter(({ documentId }) => ids.includes(documentId)),
      );
      return rows.map(({ agentId: _, ...row }): MemoryFile => {
        const file = {
          ...row,
          documentId: row.documentId as MemoryDocumentId,
          folderId: row.folderId as string,
          path: row.path as string,
        };
        const without = shown.get(row.documentId);
        if (without === undefined) return file;
        const body = without.body ?? "";
        const leftOut = [...without.leftOut];
        return { ...file, body, bodySha256: sha256(body), leftOut };
      });
    },

    harvest: (turn, files, unread) =>
      db.transaction((tx) =>
        harvestIn(tx, turn, files, unread, merge, deletions, readers),
      ),

    async sessionAgent(sessionId) {
      const row = await memorySessionOf(db, sessionId);
      return (
        row && {
          workspaceId: row.workspaceId as WorkspaceId,
          agentId: row.agentId as AgentId,
          access: lowestMemoryAccess(row.agentAccess, row.ceiling),
        }
      );
    },

    nextFolders: async (sessionId) =>
      (await memoryOfNext(db, sessionId, readers)).read,

    async conversationFolders(turnId) {
      const [turn] = await db
        .select()
        .from(conversationTurns)
        .where(eq(conversationTurns.id, turnId));
      if (turn === undefined) return [];
      const { workspaceId, agentId, conversationId } = turn;
      const agent = { workspaceId, agentId };
      const [row] = rowsOf<{
        agent_access: MemoryAccess | null;
        ceiling: MemoryAccess;
      }>(await db.execute(sql`SELECT ${memoryLevelsOf(agentId, workspaceId)}`));
      if (!row || row.agent_access === null) return [];
      const reach = {
        agentAccess: row.agent_access,
        ceiling: row.ceiling,
        requesterKind:
          requesterKindSchema.safeParse(turn.requesterKind).data ?? "unknown",
        askerKind: await turns.voiceKind(db, turnId),
      } as const;
      return conversationMemory(db, agent, conversationId, reach, readers);
    },

    recordConversationRead: (turnId, folderIds) =>
      turns.recordFolders(db, turnId, folderIds),

    async recordMount(attemptId: AttemptId, folderIds, files) {
      await db.transaction(async (tx) => {
        const names =
          files.length > 0 &&
          (await lockFolderOfSession(
            tx,
            sql`(SELECT a.session_id FROM attempts a WHERE a.id = ${attemptId})`,
          ));
        // Empty folders are a mount too: its attempt's turns write their
        // first files.
        await markMemoryMounted(tx, attemptId, folderIds);
        if (!names) return;
        await tx
          .insert(memoryMounts)
          .values(
            files.map((file) => ({
              attemptId,
              documentId: file.documentId,
              revision: file.revision,
              path: file.path,
              leftOut: [...(file.leftOut ?? [])],
            })),
          )
          .onConflictDoNothing();
      });
    },

    recordDropped: (sessionId, dropped) =>
      recordDroppedPaths(db, sessionId, dropped),

    async handDropped(sessionId, attemptId) {
      const { write } = await memoryOfNext(db, sessionId, readers);
      return write === null || (await wroteOther(db, sessionId, write.id))
        ? { paths: [], more: 0 }
        : handDroppedPaths(db, sessionId, attemptId);
    },

    async revision(workspaceId, agentId, documentId, revision) {
      const [row] = await db
        .select({
          path: memoryDocuments.path,
          body: memoryRevisions.body,
          scanStatus: memoryRevisions.scanStatus,
        })
        .from(memoryRevisions)
        .innerJoin(
          memoryDocuments,
          eq(memoryDocuments.id, memoryRevisions.documentId),
        )
        .where(
          and(
            eq(memoryDocuments.workspaceId, workspaceId),
            eq(memoryDocuments.agentId, agentId),
            eq(memoryDocuments.id, documentId),
            eq(memoryRevisions.revision, revision),
            // An erased revision has no text to bring back.
            isNull(memoryRevisions.erasedAt),
          ),
        );
      return row === undefined ? null : { ...row, path: row.path as string };
    },

    async revertFile(input): Promise<MemoryActionResult> {
      const userId = input.principal.actor?.userId ?? null;
      if (userId === null) return { outcome: "refused", reason: "not_allowed" };
      return db.transaction(async (tx) => {
        const { rows, doc } = await lockedDocument(tx, input);
        if (doc === null) return { outcome: "not_found" };
        const target = await revisionRow(tx, doc.id, input.revision);
        if (target === null || target.erasedAt !== null) {
          return { outcome: "not_found" };
        }
        if (target.scanStatus !== "clean") {
          return { outcome: "refused", reason: "not_clean" };
        }
        if (!("current" in memoryFileMove(doc.state, "revert"))) {
          return { outcome: "refused", reason: "not_allowed" };
        }
        if (await nameKept(tx, input.agentId, rows, doc)) {
          return { outcome: "refused", reason: "name_taken" };
        }
        const lines = await linesBroughtBack(tx, input.agentId, doc, target);
        const body = memoryBodyOf(lines);
        const bodySha256 = sha256(body);
        const limit = noRoomFor(rows, doc, body);
        if (limit !== null) return { outcome: "refused", reason: limit };
        const revision = doc.lastRevision + 1;
        await tx.insert(memoryRevisions).values({
          documentId: doc.id,
          revision,
          title: target.title,
          body,
          bodySha256,
          scanStatus: "clean",
          authorUserId: userId,
          sources: target.sources,
          revertedTo: target.revision,
          adoptedAt: new Date(),
        });
        await saveLineSessions(tx, [{ documentId: doc.id, revision, lines }]);
        await tx
          .update(memoryDocuments)
          .set({ ...staysIn(doc), state: "active", currentRevision: revision })
          .where(eq(memoryDocuments.id, doc.id));
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "revert_memory_file",
          ...receiptTarget(input),
          result: {
            document_id: doc.id,
            revision,
            reverted_to: target.revision,
            body_sha256: bodySha256,
          },
        });
        return { outcome: "done", receiptId };
      });
    },

    async releaseFile(input): Promise<MemoryActionResult> {
      if ((input.principal.actor?.userId ?? null) === null) {
        return { outcome: "refused", reason: "not_allowed" };
      }
      return db.transaction(async (tx) => {
        const { rows, doc } = await lockedDocument(tx, input);
        if (doc === null) return { outcome: "not_found" };
        const held = await revisionRow(tx, doc.id, input.revision);
        if (held === null || held.erasedAt !== null) {
          return { outcome: "not_found" };
        }
        if (held.scanStatus !== "quarantined") {
          return { outcome: "refused", reason: "not_quarantined" };
        }
        if (
          doc.currentRevision !== null &&
          held.revision < doc.currentRevision
        ) {
          return { outcome: "refused", reason: "older_than_current" };
        }
        if (!("current" in memoryFileMove(doc.state, "release"))) {
          return { outcome: "refused", reason: "not_allowed" };
        }
        if (await nameKept(tx, input.agentId, rows, doc)) {
          return { outcome: "refused", reason: "name_taken" };
        }
        const lines = await linesBroughtBack(tx, input.agentId, doc, held);
        const body = memoryBodyOf(lines);
        const limit = noRoomFor(rows, doc, body);
        if (limit !== null) return { outcome: "refused", reason: limit };
        // A revision's text never changes: hidden lines put back are the next.
        let current = held.revision;
        if (body !== held.body) {
          current = doc.lastRevision + 1;
          await tx.insert(memoryRevisions).values({
            documentId: doc.id,
            revision: current,
            title: held.title,
            body,
            bodySha256: sha256(body),
            scanStatus: "clean",
            authorSystem: true,
            sources: held.sources,
            adoptedAt: new Date(),
          });
          await saveLineSessions(tx, [
            { documentId: doc.id, revision: current, lines },
          ]);
        }
        await tx
          .update(memoryRevisions)
          .set({ scanStatus: "clean", adoptedAt: new Date() })
          .where(
            and(
              eq(memoryRevisions.documentId, doc.id),
              eq(memoryRevisions.revision, held.revision),
            ),
          );
        await tx
          .update(memoryDocuments)
          .set({
            ...staysIn(doc),
            state: "active",
            currentRevision: current,
          })
          .where(eq(memoryDocuments.id, doc.id));
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "release_memory_file",
          ...receiptTarget(input),
          result: {
            document_id: doc.id,
            revision: held.revision,
            body_sha256: held.bodySha256,
          },
        });
        return { outcome: "done", receiptId };
      });
    },

    async purgeFile(input): Promise<MemoryActionResult> {
      if ((input.principal.actor?.userId ?? null) === null) {
        return { outcome: "refused", reason: "not_allowed" };
      }
      return db.transaction(async (tx) => {
        const { doc } = await lockedDocument(tx, input);
        if (doc === null) return { outcome: "not_found" };
        const last = await revisionRow(tx, doc.id, doc.lastRevision);
        const receiptId = await purgeDocument(tx, input, {
          id: doc.id,
          bodySha256: doc.bodySha256 ?? last?.bodySha256 ?? null,
        });
        await recordDeletion(tx, deletions, {
          workspace_id: input.workspaceId,
          kind: "file_purged",
          at: new Date(),
          items: [{ document_id: doc.id, up_to_revision: doc.lastRevision }],
        });
        return { outcome: "done", receiptId };
      });
    },
  };
}
