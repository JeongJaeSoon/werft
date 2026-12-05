import { createHash, randomUUID } from "node:crypto";
import {
  type AgentId,
  type AttemptId,
  MEMORY_HARVEST_WHOLE_TURN_PATH,
  MEMORY_TITLE_MAX_LENGTH,
  type MemoryAccess,
  type MemoryDocumentId,
  type MemoryHarvestRefusalReason,
  type MemoryHarvestTurnRefusal,
  memoryShownPath,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  bodyBytes,
  type CheckedMemoryFile,
  checkMemoryFile,
  lowestMemoryAccess,
  MEMORY_FOLDER_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_INDEX_PATH,
  type MemoryActionResult,
  type MemoryFile,
  type MemoryFileAction,
  type MemoryFileState,
  type MemoryHarvestFileResult,
  type MemoryHarvestResult,
  type MemoryRefusalListStore,
  type MemoryRevisionErasure,
  type MemoryStore,
  type MemoryTurnRef,
  type MemoryUnreadFile,
  memoryFileMove,
  memoryHarvestRefusal,
  mergeMemoryLines,
  mergeSources,
  newIndexLines,
  type StoredMemoryHarvestAnswer,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
  turnMemoryAccess,
} from "@werft-ai/platform";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { plainEnvOf, userDisplayName } from "../access-control/index.ts";
import { agentMemoryAccessOf } from "../agents/index.ts";
import { lockedDeletedSource } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  memoryDocuments,
  memoryHarvestAnswers,
  memoryHarvestRefusals,
  memoryIndexLines,
  memoryMounts,
  memoryRevisions,
  memoryWorkspaceSettings,
} from "../schema.ts";
import {
  markMemoryMounted,
  memorySessionOf,
  memoryTurnOf,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { memoryCeilingOf } from "./ceiling.ts";
import { handDroppedPaths, recordDroppedPaths } from "./dropped-paths.ts";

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

async function revisionText(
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
async function revisionBody(
  tx: Database,
  documentId: string,
  revision: number,
): Promise<string | null> {
  const text = await revisionText(tx, documentId, revision);
  return text === null || text.erased ? null : text.body;
}

/** A file's answer as its request's row keeps it. */
function storedAnswer(
  result: MemoryHarvestFileResult,
  documentId: string | undefined,
): StoredMemoryHarvestAnswer {
  if (result.outcome === "accepted" && documentId !== undefined) {
    return { outcome: "accepted", documentId, revision: result.revision };
  }
  if (result.outcome === "quarantined") {
    return { outcome: "quarantined", revision: result.revision };
  }
  if (result.outcome === "refused") {
    return {
      outcome: "refused",
      reason: result.reason,
      ...(result.merged ? { merged: true as const } : {}),
      ...(result.held !== undefined &&
      result.current !== undefined &&
      documentId !== undefined
        ? {
            apart: {
              documentId,
              held: result.held,
              current: result.current.revision,
            },
          }
        : {}),
    };
  }
  return { outcome: result.outcome === "deleted" ? "deleted" : "unchanged" };
}

/**
 * A file's first answer, for its request sent again. What it hands back of
 * the file is read from the revisions as they are: of a file a person
 * purged since, or a revision whose text a person erased, nothing is.
 */
async function answeredAgain(
  tx: Database,
  file: CheckedMemoryFile,
  kept: StoredMemoryHarvestAnswer,
): Promise<MemoryHarvestFileResult> {
  const path = file.path;
  if (kept.outcome === "accepted") {
    const [written] = await tx
      .select({
        body: memoryRevisions.body,
        unmerged: memoryRevisions.unmerged,
        erasedAt: memoryRevisions.erasedAt,
      })
      .from(memoryRevisions)
      .where(
        and(
          eq(memoryRevisions.documentId, kept.documentId),
          eq(memoryRevisions.revision, kept.revision),
        ),
      );
    if (written?.erasedAt != null) {
      // Erased since: answered as a purged file is, with none of its text.
      // An empty body would be laid out as the session's file.
      return file.body === null
        ? { path, outcome: "unchanged" }
        : { path, outcome: "accepted", revision: kept.revision, body: null };
    }
    if (file.body === null) {
      // A deletion that was not carried out: purged since, the file is gone
      // as the session left it.
      return written === undefined
        ? { path, outcome: "unchanged" }
        : {
            path,
            outcome: "accepted",
            revision: kept.revision,
            body: written.body,
          };
    }
    return {
      path,
      outcome: "accepted",
      revision: kept.revision,
      body:
        written === undefined || written.body === file.body
          ? null
          : written.body,
      ...(written?.unmerged != null && written.unmerged.length > 0
        ? { unmerged: written.unmerged }
        : {}),
    };
  }
  if (kept.outcome === "refused") {
    const { apart, ...refused } = kept;
    const current =
      apart === undefined
        ? null
        : await revisionBody(tx, apart.documentId, apart.current);
    return {
      path,
      ...refused,
      ...(apart !== undefined && current !== null
        ? {
            held: apart.held,
            current: { revision: apart.current, body: current },
          }
        : {}),
    };
  }
  return { path, ...kept };
}

/**
 * The path a refusal row keeps, shown as a notice shows it and cut to the
 * path limit in code points. PostgreSQL text cannot hold the NUL a name may
 * have, nor the lone surrogate: sent as it is, the row would lose its end or
 * be refused whole.
 */
function refusalPath(path: string): string {
  const kept = [...memoryShownPath(path)];
  return kept.slice(0, MEMORY_TITLE_MAX_LENGTH).join("") || "(empty)";
}

async function recordRefusal(
  tx: Database,
  input: {
    workspaceId: string;
    turn: MemoryTurnRef;
    path: string;
    bodySha256: string;
    reason: MemoryHarvestRefusalReason | MemoryHarvestTurnRefusal;
    /** How a body over the size limit came, when it was not handed in so. */
    way?: "merged" | "held_apart";
  },
): Promise<void> {
  const values = {
    reason: input.reason,
    cause:
      input.reason === "size" ? (input.way ?? ("handed_in" as const)) : null,
    sessionId: input.turn.sessionId,
    turnId: input.turn.turn,
  };
  await tx
    .insert(memoryHarvestRefusals)
    .values({
      ...values,
      workspaceId: input.workspaceId,
      agentId: input.turn.agentId,
      path: refusalPath(input.path),
      bodySha256: input.bodySha256,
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
  unread: readonly MemoryUnreadFile[],
  merge: typeof mergeMemoryLines,
): Promise<MemoryHarvestResult> {
  const row = await memoryTurnOf(tx, turn.sessionId, turn.turn);
  if (row === null || row.workspaceId === null) return { refused: "no_turn" };
  const workspaceId = row.workspaceId;
  // A turn refused whole leaves one line under its session's agent, however
  // many requests it is refused over: what it wrote was not taken, and no
  // file's refusal says so.
  const refusedWhole = async (
    refused: MemoryHarvestTurnRefusal,
  ): Promise<MemoryHarvestResult> => {
    if (row.agentId !== null) {
      const agentId = row.agentId as AgentId;
      try {
        await tx.transaction((savepoint) =>
          recordRefusal(savepoint, {
            workspaceId,
            turn: { ...turn, agentId },
            path: MEMORY_HARVEST_WHOLE_TURN_PATH,
            bodySha256: sha256(`${turn.sessionId}:${turn.turn}`),
            reason: refused,
          }),
        );
      } catch {
        // The row only records the refusal; the answer still says it.
      }
    }
    return { refused };
  };
  // Only the attempt the turn was handed to, and only for the last turn its
  // session handed out: an earlier turn's name would carry what a later,
  // narrower one wrote.
  if (row.attemptId !== turn.attemptId || row.later) {
    return refusedWhole("no_turn");
  }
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
    mounted: row.mounted,
  });
  if (refused !== null) return refusedWhole(refused);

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
  const sorted = [...files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  // The same request of the same turn is that request sent again, its
  // answer lost: it is answered as it was and nothing is written, whatever
  // any session wrote since. Judged again, a file taken out would take out
  // one another session wrote back, and one answered as already so would be
  // merged into what others made of it since. A turn's next hand-in of a
  // file differs in its base revision or its body.
  const request = {
    sessionId: turn.sessionId,
    turnId: turn.turn,
    requestSha256: sha256(
      JSON.stringify([
        sorted.map((file) => [file.path, file.baseRevision, file.body]),
        unread.map((file) => [
          file.path,
          file.bytes,
          file.bodySha256,
          file.reason,
        ]),
      ]),
    ),
  };
  const [answered] = await tx
    .select({ answer: memoryHarvestAnswers.answer })
    .from(memoryHarvestAnswers)
    .where(
      and(
        eq(memoryHarvestAnswers.sessionId, request.sessionId),
        eq(memoryHarvestAnswers.turnId, request.turnId),
        eq(memoryHarvestAnswers.requestSha256, request.requestSha256),
      ),
    );
  if (answered !== undefined) {
    const again: MemoryHarvestFileResult[] = [];
    for (const [at, file] of sorted.entries()) {
      const kept = answered.answer[at];
      if (kept !== undefined) again.push(await answeredAgain(tx, file, kept));
    }
    return {
      files: [
        ...again,
        ...unread.map((file) => ({
          path: file.path,
          outcome: "refused" as const,
          reason: file.reason,
        })),
      ],
    };
  }
  type FileOutcome = {
    result: MemoryHarvestFileResult;
    row?: FolderRow;
    documentId?: string;
  };
  const refuse = async (
    db: Database,
    path: string,
    body: string,
    reason: MemoryHarvestRefusalReason,
    way?: "merged" | "held_apart",
  ): Promise<FileOutcome> => {
    await recordRefusal(db, {
      workspaceId,
      turn,
      path,
      bodySha256: sha256(body),
      reason,
      ...(way === undefined ? {} : { way }),
    });
    return {
      result: {
        path,
        outcome: "refused",
        reason,
        ...(way === undefined ? {} : { merged: true as const }),
      },
    };
  };

  const harvestFile = async (
    db: Database,
    file: CheckedMemoryFile,
  ): Promise<FileOutcome> => {
    const doc = byPath.get(file.path);
    const state: MemoryFileState = doc?.state ?? "absent";
    if (file.body === null) {
      const move = memoryFileMove(state, "harvest_delete");
      if (doc === undefined || !("current" in move)) {
        return { result: { path: file.path, outcome: "unchanged" } };
      }
      // Only the revision the session's copy came from is taken out. A file
      // another session wrote since stays, and the session is handed it:
      // what it deleted was not what the folder has now.
      if (
        doc.currentRevision !== null &&
        file.baseRevision !== doc.currentRevision
      ) {
        return {
          documentId: doc.id,
          result: {
            path: file.path,
            outcome: "accepted",
            revision: doc.currentRevision,
            body: (await revisionBody(db, doc.id, doc.currentRevision)) ?? "",
          },
        };
      }
      await db
        .update(memoryDocuments)
        .set({ state: move.to })
        .where(eq(memoryDocuments.id, doc.id));
      return {
        result: { path: file.path, outcome: "deleted" },
        row: { ...doc, state: move.to },
      };
    }
    if (whole !== null) {
      return refuse(db, file.path, file.body, whole);
    }
    let body = file.body;
    let verdict =
      file.verdict ??
      checkMemoryFile({ path: file.path, body, variableValues });
    let unmerged: string[] = [];
    let merged = false;
    // Set when both sessions changed the file too much to be lined up: the
    // folder's file as it stands, which stays.
    let apart: { revision: number; body: string } | undefined;
    if (
      verdict.kind !== "refused" &&
      doc?.currentRevision != null &&
      file.baseRevision !== doc.currentRevision &&
      // A file another session deleted is written as this one left it.
      (file.path === MEMORY_INDEX_PATH || state === "active")
    ) {
      // Another session changed the file since this one's copy was mounted:
      // neither one's lines are dropped for the other's.
      const current =
        (await revisionBody(db, doc.id, doc.currentRevision)) ?? "";
      const read =
        file.baseRevision === null
          ? null
          : await revisionText(db, doc.id, file.baseRevision);
      // A base whose text a person erased is nothing to line up against:
      // the file is held apart as one changed too much to be lined up.
      const both = read?.erased
        ? null
        : merge({ current, base: read?.body ?? "", mine: body });
      if (both === null) {
        // A deleted file leaves the folder nothing to keep in its place:
        // this session's is written as it left it.
        if (state === "active") {
          apart = { revision: doc.currentRevision, body: current };
        }
      } else {
        unmerged = both.unmerged;
        body = both.body;
        verdict = checkMemoryFile({ path: file.path, body, variableValues });
        merged = true;
      }
    }
    if (verdict.kind === "refused") {
      return refuse(
        db,
        file.path,
        body,
        verdict.reason,
        merged ? "merged" : undefined,
      );
    }
    const bodySha256 = sha256(body);
    if (
      apart === undefined &&
      state === "active" &&
      doc?.bodySha256 === bodySha256
    ) {
      return { result: { path: file.path, outcome: "unchanged" } };
    }
    // A file that could not be lined up is held as one a person must let
    // in is: the folder keeps the other session's file, and this session's
    // is a revision beside it, not lost.
    const clean = verdict.kind === "clean" && apart === undefined;
    const move = memoryFileMove(
      state,
      clean ? "harvest_clean" : "harvest_quarantined",
    );
    if (!("current" in move)) {
      return { result: { path: file.path, outcome: "unchanged" } };
    }
    if (move.current === "written") {
      const size = folderSize([...byPath.values()]);
      const wasActive = state === "active";
      if (!wasActive && size.files + 1 > MEMORY_FOLDER_MAX_FILES) {
        return refuse(db, file.path, body, "file_count");
      }
      const bytes =
        size.bytes - (wasActive ? (doc?.bytes ?? 0) : 0) + bodyBytes(body);
      if (bytes > MEMORY_FOLDER_MAX_BYTES) {
        return refuse(db, file.path, body, "folder_size");
      }
    }
    // The turn's sources and the file's before it: what is in it came from both.
    const before = sourceSetOf(doc?.sources ?? null);
    const direct = mergeSources([turnSources.direct, before.direct]);
    const inherited = mergeSources([turnSources.inherited, before.inherited]);
    if (before.overflow || direct.overflow || inherited.overflow) {
      return refuse(db, file.path, body, "sources_overflow");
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
      await db.insert(memoryDocuments).values({
        id: documentId,
        workspaceId,
        scope: "agent",
        agentId: turn.agentId,
        path: file.path,
        state: "quarantined",
      });
    }
    const revision = (doc?.lastRevision ?? 0) + 1;
    await db.insert(memoryRevisions).values({
      documentId,
      revision,
      title: file.path,
      body,
      bodySha256,
      scanStatus: clean ? "clean" : "quarantined",
      authorSessionId: turn.sessionId,
      authorTurnId: turn.turn,
      sources,
      unmerged: unmerged.length > 0 ? unmerged : null,
      adoptedAt: clean ? new Date() : null,
    });
    const written = move.current === "written";
    await db
      .update(memoryDocuments)
      .set({
        state: move.to,
        ...(written ? { currentRevision: revision } : {}),
      })
      .where(eq(memoryDocuments.id, documentId));
    if (written && file.path === MEMORY_INDEX_PATH && row.sources !== null) {
      const previous =
        doc?.currentRevision != null
          ? ((await revisionBody(db, documentId, doc.currentRevision)) ?? "")
          : "";
      const lines = newIndexLines(previous, body);
      if (lines.length > 0) {
        await db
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
    const kept: FolderRow = {
      id: documentId,
      path: file.path,
      state: move.to,
      currentRevision: written ? revision : (doc?.currentRevision ?? null),
      bodySha256: written ? bodySha256 : (doc?.bodySha256 ?? null),
      bytes: written ? bodyBytes(body) : (doc?.bytes ?? null),
      sources: written ? sources : (doc?.sources ?? null),
      lastRevision: revision,
    };
    if (apart !== undefined) {
      // Recorded as not taken, under the hash of the revision held apart.
      await refuse(db, file.path, body, "size", "held_apart");
      return {
        row: kept,
        documentId,
        result: {
          path: file.path,
          outcome: "refused",
          reason: "size",
          merged: true,
          held: revision,
          current: apart,
        },
      };
    }
    return {
      row: kept,
      documentId,
      result: clean
        ? {
            path: file.path,
            outcome: "accepted",
            revision,
            body: body === file.body ? null : body,
            ...(unmerged.length > 0 ? { unmerged } : {}),
          }
        : { path: file.path, outcome: "quarantined", revision },
    };
  };

  const results: MemoryHarvestFileResult[] = [];
  const answers: StoredMemoryHarvestAnswer[] = [];
  for (const file of sorted) {
    let outcome: FileOutcome;
    try {
      // A file the database will not take is refused alone: its savepoint
      // goes, and the turn's other files are kept.
      outcome = await tx.transaction((savepoint) =>
        harvestFile(savepoint, file),
      );
    } catch {
      outcome = {
        result: { path: file.path, outcome: "refused", reason: "check_failed" },
      };
      try {
        await tx.transaction((savepoint) =>
          recordRefusal(savepoint, {
            workspaceId,
            turn,
            path: file.path,
            bodySha256: sha256(file.body ?? ""),
            reason: "check_failed",
          }),
        );
      } catch {
        // The row only records the refusal; the result above still says it.
      }
    }
    if (outcome.row !== undefined) byPath.set(file.path, outcome.row);
    results.push(outcome.result);
    answers.push(storedAnswer(outcome.result, outcome.documentId));
  }
  // A file handed in without its body is recorded as not taken, under the
  // hash and the reason its worker gave.
  for (const file of unread) {
    try {
      await tx.transaction((savepoint) =>
        recordRefusal(savepoint, {
          workspaceId,
          turn,
          path: file.path,
          bodySha256: file.bodySha256,
          reason: file.reason,
        }),
      );
    } catch {
      // The row only records the refusal; the result below still says it.
    }
    results.push({ path: file.path, outcome: "refused", reason: file.reason });
  }
  // Only a session's last turn hands in: its earlier turns' answers go.
  await tx
    .delete(memoryHarvestAnswers)
    .where(
      and(
        eq(memoryHarvestAnswers.sessionId, request.sessionId),
        lt(memoryHarvestAnswers.turnId, request.turnId),
      ),
    );
  await tx.insert(memoryHarvestAnswers).values({ ...request, answer: answers });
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
          eq(memoryDocuments.workspaceId, input.workspaceId),
          eq(memoryDocuments.agentId, input.agentId),
          eq(memoryDocuments.scope, "agent"),
          eq(memoryDocuments.id, input.documentId),
          eq(memoryRevisions.revision, input.revision),
        ),
      );
    if (row === undefined) return { outcome: "not_found" };
    if (row.erasedAt !== null && row.erasedBy !== null) {
      return {
        outcome: "erased",
        erasedAt: row.erasedAt,
        erasedBy: await eraserOf(tx, row.erasedBy),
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
    return {
      outcome: "erased",
      erasedAt: done?.erasedAt ?? new Date(),
      erasedBy: await eraserOf(tx, input.erasedBy),
    };
  });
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

/** `merge` is how two sessions' versions of one file become one. */
export function createPostgresMemoryStore(
  db: Database,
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

    harvest: (turn, files, variableValues, unread) =>
      db.transaction((tx) =>
        harvestIn(tx, turn, files, variableValues, unread, merge),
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

    async conversationAccess(workspaceId, agentId) {
      const [row] = rowsOf<{
        agent_access: MemoryAccess | null;
        ceiling: MemoryAccess;
      }>(
        await db.execute(sql`
          SELECT ${agentMemoryAccessOf(agentId)} AS agent_access,
            ${memoryCeilingOf(workspaceId)} AS ceiling`),
      );
      if (!row || row.agent_access === null) return "off";
      // Judged as any turn is, with nothing of the place closing it but
      // that it is a conversation turn.
      return turnMemoryAccess({
        agentAccess: row.agent_access,
        ceiling: row.ceiling,
        scope: "workspace",
        requesterKind: "user",
        slackUserKind: null,
        slackPlace: "internal",
        preview: false,
        conversation: true,
        earlierBelowReadWrite: false,
      });
    },

    async recordMount(attemptId: AttemptId, files) {
      await db.transaction(async (tx) => {
        // An empty folder is a mount too: its attempt's turns write the
        // agent's first files.
        await markMemoryMounted(tx, attemptId);
        if (files.length === 0) return;
        await tx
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
      });
    },

    recordDropped: (sessionId, dropped) =>
      recordDroppedPaths(db, sessionId, dropped),

    handDropped: (sessionId, attemptId) =>
      handDroppedPaths(db, sessionId, attemptId),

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
