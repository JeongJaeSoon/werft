import { createHash, randomUUID } from "node:crypto";
import {
  type AgentId,
  type AttemptId,
  MEMORY_TITLE_MAX_LENGTH,
  type MemoryAccess,
  type MemoryDocumentId,
  type MemoryHarvestRefusalReason,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  bodyBytes,
  type CheckedMemoryFile,
  checkMemoryFile,
  MEMORY_FOLDER_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_INDEX_PATH,
  type MemoryActionResult,
  type MemoryFile,
  type MemoryFileAction,
  type MemoryFileState,
  type MemoryHarvestFileResult,
  type MemoryHarvestResult,
  type MemoryStore,
  type MemoryTurnRef,
  memoryFileMove,
  memoryHarvestRefusal,
  mergeIndexLines,
  mergeSources,
  newIndexLines,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { plainEnvOf } from "../access-control/index.ts";
import { agentMemoryAccessOf } from "../agents/index.ts";
import { lockedDeletedSource } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  memoryDocuments,
  memoryHarvestRefusals,
  memoryIndexLines,
  memoryMounts,
  memoryRevisions,
  memoryWorkspaceSettings,
} from "../schema.ts";
import { memoryTurnOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * One agent's folder changes one at a time: a harvest, and a person's revert,
 * release or purge. A harvest takes its sources' mark locks before this one.
 */
async function lockFolder(tx: Database, agentId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('memory_folder'), hashtext(${agentId}))`,
  );
}

type FolderRow = {
  id: string;
  path: string;
  state: MemoryFileState;
  currentRevision: number | null;
  bodySha256: string | null;
  bytes: number | null;
  sources: unknown;
  lastRevision: number;
};

async function folderRows(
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

/** How many files the folder mounts, and how many bytes they hold. */
function folderSize(rows: readonly FolderRow[]) {
  const active = rows.filter((row) => row.state === "active");
  return {
    files: active.length,
    bytes: active.reduce((sum, row) => sum + (row.bytes ?? 0), 0),
  };
}

async function revisionBody(
  tx: Database,
  documentId: string,
  revision: number,
): Promise<string | null> {
  const [row] = await tx
    .select({ body: memoryRevisions.body })
    .from(memoryRevisions)
    .where(
      and(
        eq(memoryRevisions.documentId, documentId),
        eq(memoryRevisions.revision, revision),
      ),
    );
  return row?.body ?? null;
}

async function recordRefusal(
  tx: Database,
  input: {
    workspaceId: string;
    turn: MemoryTurnRef;
    path: string;
    body: string;
    reason: MemoryHarvestRefusalReason;
  },
): Promise<void> {
  const values = {
    reason: input.reason,
    sessionId: input.turn.sessionId,
    turnId: input.turn.turn,
  };
  await tx
    .insert(memoryHarvestRefusals)
    .values({
      ...values,
      workspaceId: input.workspaceId,
      agentId: input.turn.agentId,
      path: input.path.slice(0, MEMORY_TITLE_MAX_LENGTH) || "(empty)",
      bodySha256: sha256(input.body),
    })
    .onConflictDoUpdate({
      target: [
        memoryHarvestRefusals.agentId,
        memoryHarvestRefusals.path,
        memoryHarvestRefusals.bodySha256,
      ],
      set: { ...values, lastAt: sql`now()` },
    });
}

async function harvestIn(
  tx: Database,
  turn: MemoryTurnRef,
  files: readonly CheckedMemoryFile[],
  variableValues: readonly string[],
): Promise<MemoryHarvestResult> {
  const row = await memoryTurnOf(tx, turn.sessionId, turn.turn);
  if (row === null || row.workspaceId === null) return { refused: "no_turn" };
  const workspaceId = row.workspaceId;
  const [levels] = rowsOf<{
    agent_access: string | null;
    ceiling: string | null;
  }>(
    await tx.execute(
      sql`SELECT ${agentMemoryAccessOf(turn.agentId)} AS agent_access, (SELECT s.access_ceiling FROM ${memoryWorkspaceSettings} s WHERE s.workspace_id = ${workspaceId}) AS ceiling`,
    ),
  );
  const refused = memoryHarvestRefusal({
    agentId: turn.agentId,
    sessionAgentId: row.agentId as AgentId | null,
    agentAccess: (levels?.agent_access ?? "off") as MemoryAccess,
    ceiling: (levels?.ceiling ?? "read_write") as MemoryAccess,
    turnAccess: row.memoryAccess as MemoryAccess | null,
  });
  if (refused !== null) return { refused };

  const turnSources = sourceSetOf(row.sources);
  const whole: MemoryHarvestRefusalReason | null = turnSources.overflow
    ? "sources_overflow"
    : (await lockedDeletedSource(tx, {
          workspaceId,
          sessionId: turn.sessionId,
          sources: row.sources,
          throughTurn: turn.turn,
        })) !== null
      ? "source_deleted"
      : null;

  await lockFolder(tx, turn.agentId);
  const rows = await folderRows(tx, workspaceId, turn.agentId);
  const byPath = new Map(rows.map((one) => [one.path, one]));
  const results: MemoryHarvestFileResult[] = [];
  const refuse = async (
    path: string,
    body: string,
    reason: MemoryHarvestRefusalReason,
  ) => {
    await recordRefusal(tx, { workspaceId, turn, path, body, reason });
    results.push({ path, outcome: "refused", reason });
  };

  const sorted = [...files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  for (const file of sorted) {
    const doc = byPath.get(file.path);
    const state: MemoryFileState = doc?.state ?? "absent";
    if (file.body === null) {
      const move = memoryFileMove(state, "harvest_delete");
      if (doc === undefined || !("current" in move)) {
        results.push({ path: file.path, outcome: "unchanged" });
        continue;
      }
      await tx
        .update(memoryDocuments)
        .set({ state: move.to })
        .where(eq(memoryDocuments.id, doc.id));
      byPath.set(file.path, { ...doc, state: move.to });
      results.push({ path: file.path, outcome: "deleted" });
      continue;
    }
    if (whole !== null) {
      await refuse(file.path, file.body, whole);
      continue;
    }
    let body = file.body;
    let verdict =
      file.verdict ??
      checkMemoryFile({ path: file.path, body, variableValues });
    if (
      verdict.kind !== "refused" &&
      file.path === MEMORY_INDEX_PATH &&
      doc?.currentRevision != null &&
      file.baseRevision !== doc.currentRevision
    ) {
      // Another session changed the index since this one's copy was mounted.
      const current =
        (await revisionBody(tx, doc.id, doc.currentRevision)) ?? "";
      const base =
        file.baseRevision === null
          ? ""
          : ((await revisionBody(tx, doc.id, file.baseRevision)) ?? "");
      body = mergeIndexLines({ current, base, mine: body });
      verdict = checkMemoryFile({ path: file.path, body, variableValues });
    }
    if (verdict.kind === "refused") {
      await refuse(file.path, body, verdict.reason);
      continue;
    }
    const bodySha256 = sha256(body);
    if (state === "active" && doc?.bodySha256 === bodySha256) {
      results.push({ path: file.path, outcome: "unchanged" });
      continue;
    }
    const move = memoryFileMove(
      state,
      verdict.kind === "clean" ? "harvest_clean" : "harvest_quarantined",
    );
    if (!("current" in move)) {
      results.push({ path: file.path, outcome: "unchanged" });
      continue;
    }
    if (move.current === "written") {
      const size = folderSize([...byPath.values()]);
      const wasActive = state === "active";
      if (!wasActive && size.files + 1 > MEMORY_FOLDER_MAX_FILES) {
        await refuse(file.path, body, "file_count");
        continue;
      }
      const bytes =
        size.bytes - (wasActive ? (doc?.bytes ?? 0) : 0) + bodyBytes(body);
      if (bytes > MEMORY_FOLDER_MAX_BYTES) {
        await refuse(file.path, body, "folder_size");
        continue;
      }
    }
    // The turn's sources and the file's before it: what is in it came from both.
    const before = sourceSetOf(doc?.sources ?? null);
    const direct = mergeSources([turnSources.direct, before.direct]);
    const inherited = mergeSources([turnSources.inherited, before.inherited]);
    if (before.overflow || direct.overflow || inherited.overflow) {
      await refuse(file.path, body, "sources_overflow");
      continue;
    }
    const sources = storedSourceSet({
      direct: direct.keys,
      inherited: inherited.keys,
      overflow: false,
    });

    let documentId = doc?.id;
    if (documentId === undefined) {
      documentId = randomUUID();
      // Held until its first revision is in: an active row needs one.
      await tx.insert(memoryDocuments).values({
        id: documentId,
        workspaceId,
        scope: "agent",
        agentId: turn.agentId,
        path: file.path,
        state: "quarantined",
      });
    }
    const revision = (doc?.lastRevision ?? 0) + 1;
    const clean = verdict.kind === "clean";
    await tx.insert(memoryRevisions).values({
      documentId,
      revision,
      title: file.path,
      body,
      bodySha256,
      scanStatus: clean ? "clean" : "quarantined",
      authorSessionId: turn.sessionId,
      authorTurnId: turn.turn,
      sources,
      adoptedAt: clean ? new Date() : null,
    });
    const written = move.current === "written";
    await tx
      .update(memoryDocuments)
      .set({
        state: move.to,
        ...(written ? { currentRevision: revision } : {}),
      })
      .where(eq(memoryDocuments.id, documentId));
    if (written && file.path === MEMORY_INDEX_PATH && row.sources !== null) {
      const previous =
        doc?.currentRevision != null
          ? ((await revisionBody(tx, documentId, doc.currentRevision)) ?? "")
          : "";
      const lines = newIndexLines(previous, body);
      if (lines.length > 0) {
        await tx
          .insert(memoryIndexLines)
          .values(
            lines.map((line) => ({
              documentId: documentId as string,
              lineSha256: sha256(line),
              sources: row.sources as StoredSourceSet,
            })),
          )
          .onConflictDoNothing();
      }
    }
    byPath.set(file.path, {
      id: documentId,
      path: file.path,
      state: move.to,
      currentRevision: written ? revision : (doc?.currentRevision ?? null),
      bodySha256: written ? bodySha256 : (doc?.bodySha256 ?? null),
      bytes: written ? bodyBytes(body) : (doc?.bytes ?? null),
      sources: written ? sources : (doc?.sources ?? null),
      lastRevision: revision,
    });
    results.push(
      clean
        ? {
            path: file.path,
            outcome: "accepted",
            revision,
            body: body === file.body ? null : body,
          }
        : { path: file.path, outcome: "quarantined", revision },
    );
  }
  return { files: results };
}

async function lockedDocument(tx: Database, input: MemoryFileAction) {
  await lockFolder(tx, input.agentId);
  const rows = await folderRows(tx, input.workspaceId, input.agentId);
  return {
    rows,
    doc: rows.find((row) => row.id === input.documentId) ?? null,
  };
}

/** Whether making `doc` current with a body of `bytes` keeps the folder in its limits. */
function overLimit(
  rows: readonly FolderRow[],
  doc: FolderRow,
  bytes: number,
): "file_count" | "folder_size" | null {
  const size = folderSize(rows);
  const wasActive = doc.state === "active";
  if (!wasActive && size.files + 1 > MEMORY_FOLDER_MAX_FILES) {
    return "file_count";
  }
  const after = size.bytes - (wasActive ? (doc.bytes ?? 0) : 0) + bytes;
  return after > MEMORY_FOLDER_MAX_BYTES ? "folder_size" : null;
}

const receiptTarget = (input: MemoryFileAction) => ({
  resource: { kind: "agent", id: input.agentId },
  workspaceId: input.workspaceId,
});

export function createPostgresMemoryStore(db: Database): MemoryStore {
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
    async folder(workspaceId: WorkspaceId, agentId: AgentId) {
      const rows = await db
        .select({
          documentId: memoryDocuments.id,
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
            eq(memoryDocuments.workspaceId, workspaceId),
            eq(memoryDocuments.agentId, agentId),
            eq(memoryDocuments.scope, "agent"),
            eq(memoryDocuments.state, "active"),
            eq(memoryRevisions.scanStatus, "clean"),
          ),
        )
        .orderBy(memoryDocuments.path);
      return rows.map(
        (row): MemoryFile => ({
          ...row,
          documentId: row.documentId as MemoryDocumentId,
          path: row.path as string,
        }),
      );
    },

    async turnVariableValues(turn) {
      const row = await memoryTurnOf(db, turn.sessionId, turn.turn);
      return Object.values(plainEnvOf(row?.envStart) ?? {});
    },

    harvest: (turn, files, variableValues) =>
      db.transaction((tx) => harvestIn(tx, turn, files, variableValues)),

    async recordMount(attemptId: AttemptId, files) {
      if (files.length === 0) return;
      await db
        .insert(memoryMounts)
        .values(
          files.map((file) => ({
            attemptId,
            documentId: file.documentId,
            revision: file.revision,
            path: file.path,
          })),
        )
        .onConflictDoNothing();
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
        if (target === null) return { outcome: "not_found" };
        if (target.scanStatus !== "clean") {
          return { outcome: "refused", reason: "not_clean" };
        }
        if (!("current" in memoryFileMove(doc.state, "revert"))) {
          return { outcome: "refused", reason: "not_allowed" };
        }
        const limit = overLimit(rows, doc, bodyBytes(target.body));
        if (limit !== null) return { outcome: "refused", reason: limit };
        const revision = doc.lastRevision + 1;
        await tx.insert(memoryRevisions).values({
          documentId: doc.id,
          revision,
          title: target.title,
          body: target.body,
          bodySha256: target.bodySha256,
          scanStatus: "clean",
          authorUserId: userId,
          sources: target.sources,
          revertedTo: target.revision,
          adoptedAt: new Date(),
        });
        await tx
          .update(memoryDocuments)
          .set({ state: "active", currentRevision: revision })
          .where(eq(memoryDocuments.id, doc.id));
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "revert_memory_file",
          ...receiptTarget(input),
          result: {
            document_id: doc.id,
            revision,
            reverted_to: target.revision,
            body_sha256: target.bodySha256,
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
        if (held === null) return { outcome: "not_found" };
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
        const limit = overLimit(rows, doc, bodyBytes(held.body));
        if (limit !== null) return { outcome: "refused", reason: limit };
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
          .set({ state: "active", currentRevision: held.revision })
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
        await tx.delete(memoryDocuments).where(eq(memoryDocuments.id, doc.id));
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "purge_memory_file",
          ...receiptTarget(input),
          result: {
            document_id: doc.id,
            body_sha256: doc.bodySha256 ?? last?.bodySha256 ?? null,
          },
        });
        return { outcome: "done", receiptId };
      });
    },
  };
}
