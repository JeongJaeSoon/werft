import { randomUUID } from "node:crypto";
import {
  type AgentId,
  MEMORY_HARVEST_WHOLE_TURN_PATH,
  type MemoryAccess,
  type MemoryHarvestRefusalReason,
  type MemoryHarvestTurnRefusal,
  memoryPathBeside,
} from "@werft-ai/contracts";
import {
  bodyBytes,
  type CheckedMemoryFile,
  checkMemoryFile,
  type DeletionRecords,
  lineUpMemoryFile,
  MEMORY_FOLDER_DIRECTORIES,
  MEMORY_INDEX_PATH,
  type MemoryDeletionRecord,
  type MemoryFolderDirectory,
  type MemoryHarvestFileResult,
  type MemoryHarvestResult,
  type MemoryTurnRef,
  type MemoryUnreadFile,
  memoryFileNeedsLineUp,
  memoryFolderFull,
  memoryHarvestDeletion,
  memoryHarvestRefusal,
  memoryHarvestWrite,
  memoryLineTexts,
  type mergeMemoryLines,
  newIndexLines,
  type SourceSet,
  type StoredMemoryHarvestAnswer,
  type StoredSourceSet,
  sourceSetOf,
  storedMemoryHarvestAnswer,
  storedSourceSet,
  unionSourceSets,
  withoutRemovedLines,
} from "@werft-ai/platform";
import { and, eq, gt, isNotNull, lt, sql } from "drizzle-orm";
import { memoryLevelsOf } from "../agents/index.ts";
import { lockedDeletedSource } from "../conversations/index.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import {
  memoryDocuments,
  memoryHarvestAnswers,
  memoryHarvestRefusals,
  memoryIndexLines,
  memoryMounts,
  memoryRevisions,
} from "../schema.ts";
import { memorySince, memoryTurnOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type FolderRow,
  filesByPath,
  folderForWriting,
  lockFolderOfLive,
  refusalKey,
  removedLineKey,
  revisionBody,
  revisionText,
  sha256,
  staysIn,
} from "./folder.ts";
import type { MemoryReaders } from "./readers.ts";
import { keepUnsavedFiles, refusalPath } from "./unsaved-files.ts";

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
  if (kept.outcome === "accepted" && kept.beside !== undefined) {
    const theirs = await revisionBody(tx, kept.documentId, kept.revision);
    // The file that has the name is gone since: so it is from the session's
    // folder. The one kept beside it is handed out with the next mount.
    if (theirs === null) return { path, outcome: "deleted" };
    const [mine] = await tx
      .select({ path: memoryDocuments.path })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.id, kept.beside.documentId));
    return {
      path,
      outcome: "accepted",
      revision: kept.revision,
      body: theirs,
      ...(mine === undefined
        ? {}
        : {
            beside: {
              path: mine.path as string,
              revision: kept.beside.revision,
            },
          }),
    };
  }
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

async function recordRefusal(
  tx: Database,
  input: {
    workspaceId: string;
    turn: MemoryTurnRef;
    path: string;
    bodySha256: string;
    reason: MemoryHarvestRefusalReason | MemoryHarvestTurnRefusal;
    /** The folder the file is for; null for a turn refused whole. */
    folderId: string | null;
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
      folderId: input.folderId,
      path: refusalPath(input.path),
      bodySha256:
        input.folderId === null
          ? input.bodySha256
          : refusalKey(input.folderId, input.bodySha256),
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

/** A refusal row in a savepoint of its own: the row only records the refusal. */
async function recordRefusalAlone(
  tx: Database,
  input: Parameters<typeof recordRefusal>[1],
): Promise<void> {
  try {
    await tx.transaction((savepoint) => recordRefusal(savepoint, input));
  } catch {
    // The answer still says it.
  }
}

type HarvestTurnRow = NonNullable<Awaited<ReturnType<typeof memoryTurnOf>>>;

/** The turn a harvest is for, once it may hand files in. */
type HarvestTurn = {
  ref: MemoryTurnRef;
  row: HarvestTurnRow;
  workspaceId: string;
  /** The one folder it writes, and what its worker names it. */
  folderId: string;
  directory: MemoryFolderDirectory;
  sources: SourceSet;
  /** Why every body it hands in is refused, whatever the body holds. */
  whole: MemoryHarvestRefusalReason | null;
};

/**
 * Reads the turn's row again and judges whether it may hand anything in:
 * only the attempt the turn was handed to, and only for the last turn its
 * session handed out, since an earlier turn's name would carry what a
 * later, narrower one wrote.
 */
async function judgedTurn(
  tx: Database,
  ref: MemoryTurnRef,
  handedIn: readonly { directory: string | null; path: string }[],
  readers: MemoryReaders,
): Promise<HarvestTurn | { refused: MemoryHarvestTurnRefusal }> {
  const row = await memoryTurnOf(tx, ref.sessionId, ref.turn);
  if (row === null || row.workspaceId === null) return { refused: "no_turn" };
  const workspaceId = row.workspaceId;
  // A turn refused whole leaves one line under its session's agent, however
  // many requests it is refused over: what it wrote was not taken, and no
  // file's refusal says so.
  const refusedWhole = async (refused: MemoryHarvestTurnRefusal) => {
    if (row.agentId !== null && (await lockFolderOfLive(tx, row.agentId))) {
      await recordRefusalAlone(tx, {
        workspaceId,
        turn: { ...ref, agentId: row.agentId as AgentId },
        folderId: null,
        path: MEMORY_HARVEST_WHOLE_TURN_PATH,
        bodySha256: sha256(`${ref.sessionId}:${ref.turn}`),
        reason: refused,
      });
      if (row.writeFolderId !== null) {
        await keepUnsavedFiles(
          tx,
          {
            ...ref,
            folderIds: row.folderIds ?? [],
            writeFolderId: row.writeFolderId,
          },
          handedIn.map((file) => ({
            path: named(file),
            directory: file.directory,
            reason: refused,
            way: null,
            lines: [],
          })),
        );
      }
    }
    return { refused };
  };
  if (row.attemptId !== ref.attemptId || row.later) {
    return refusedWhole("no_turn");
  }
  const [levels] = rowsOf<{
    agent_access: string | null;
    ceiling: string | null;
  }>(await tx.execute(sql`SELECT ${memoryLevelsOf(ref.agentId, workspaceId)}`));
  // Whatever the turn's row says, its place is judged again: who reads it or
  // asked for it may have changed while it ran. It still writes only the
  // folder it was handed to write, and only while all it was handed is still
  // for the people who read that folder.
  const now = await memorySince(tx, ref.sessionId, ref.turn, readers);
  const write =
    now.write !== null &&
    now.write.id === row.writeFolderId &&
    row.folderIds?.every((id) => now.read.some((one) => one.id === id)) === true
      ? now.write
      : null;
  const refused = memoryHarvestRefusal({
    agentId: ref.agentId,
    sessionAgentId: row.agentId as AgentId | null,
    agentAccess: (levels?.agent_access ?? "off") as MemoryAccess,
    ceiling: (levels?.ceiling ?? "read_write") as MemoryAccess,
    turnAccess:
      write === null ? "off" : ((row.memoryAccess ?? "off") as MemoryAccess),
    mounted: row.mounted,
  });
  if (refused !== null || write === null) {
    return refusedWhole(refused ?? "turn_not_read_write");
  }

  const sources = sourceSetOf(row.sources);
  const whole: MemoryHarvestRefusalReason | null = sources.overflow
    ? "sources_overflow"
    : (await lockedDeletedSource(tx, {
          workspaceId,
          sessionId: ref.sessionId,
          sources: row.sources,
          throughTurn: ref.turn,
        })) !== null
      ? "source_deleted"
      : null;
  return {
    ref,
    row,
    workspaceId,
    folderId: write.id,
    directory: MEMORY_FOLDER_DIRECTORIES[write.key.kind],
    sources,
    whole,
  };
}

/** A file as its worker named it, which its answer is given under. */
const named = (file: { directory: string | null; path: string }) =>
  file.directory === null ? file.path : `${file.directory}/${file.path}`;

const answerTo = (
  file: { directory: string | null; path: string },
  result: MemoryHarvestFileResult,
): MemoryHarvestFileResult => ({
  ...result,
  path: named(file),
  ...(result.outcome === "accepted" && result.beside !== undefined
    ? {
        beside: {
          ...result.beside,
          path: named({ ...file, path: result.beside.path }),
        },
      }
    : {}),
});

/**
 * The same request of the same turn is that request sent again, its answer
 * lost: it is answered as it was and nothing is written, whatever any
 * session wrote since. Judged again, a file taken out would take out one
 * another session wrote back, and one answered as already so would be
 * merged into what others made of it since. A turn's next hand-in of a file
 * differs in its base revision or its body.
 */
function harvestRequest(
  ref: MemoryTurnRef,
  sorted: readonly CheckedMemoryFile[],
  unread: readonly MemoryUnreadFile[],
) {
  return {
    sessionId: ref.sessionId,
    turnId: ref.turn,
    requestSha256: sha256(
      JSON.stringify([
        sorted.map((file) => [named(file), file.baseRevision, file.body]),
        unread.map((file) => [
          named(file),
          file.bytes,
          file.bodySha256,
          file.reason,
        ]),
      ]),
    ),
  };
}

type HarvestRequest = ReturnType<typeof harvestRequest>;

/** The first answer of a request sent again; null for a request not answered yet. */
async function answerAgain(
  tx: Database,
  request: HarvestRequest,
  sorted: readonly CheckedMemoryFile[],
  unread: readonly MemoryUnreadFile[],
): Promise<MemoryHarvestResult | null> {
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
  if (answered === undefined) return null;
  const again: MemoryHarvestFileResult[] = [];
  for (const [at, file] of sorted.entries()) {
    const kept = answered.answer[at];
    if (kept !== undefined) {
      again.push(answerTo(file, await answeredAgain(tx, file, kept)));
    }
  }
  return {
    files: [
      ...again,
      ...unread.map((file) => ({
        path: named(file),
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
  /** Of the file kept beside `documentId`'s. */
  besideId?: string;
  /** The lines of what was handed in that a secret is on. */
  lines?: number[];
};

/**
 * The lines of `written` that say what the `found` lines of `checked` do:
 * what is checked may be merged with another session's, or have lost lines.
 */
function linesAsWritten(
  written: string,
  checked: string,
  found: readonly number[],
): number[] {
  const texts = checked.split("\n");
  const held = new Set(found.map((line) => texts[line - 1]));
  return written
    .split("\n")
    .flatMap((text, at) => (held.has(text) ? [at + 1] : []));
}

async function refuseFile(
  db: Database,
  turn: HarvestTurn,
  path: string,
  body: string,
  reason: MemoryHarvestRefusalReason,
  way?: "merged" | "held_apart",
): Promise<FileOutcome> {
  await recordRefusal(db, {
    workspaceId: turn.workspaceId,
    turn: turn.ref,
    folderId: turn.folderId,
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
}

async function harvestDeletion(
  db: Database,
  sessionId: string,
  doc: FolderRow | undefined,
  path: string,
  baseRevision: number | null,
): Promise<FileOutcome> {
  const deletion = memoryHarvestDeletion({
    state: doc?.state ?? "absent",
    exists: doc !== undefined,
    handed: doc !== undefined && (await wasHanded(db, sessionId, doc.id)),
    baseRevision,
    currentRevision: doc?.currentRevision ?? null,
  });
  if (doc === undefined || deletion.kind === "unchanged") {
    return { result: { path, outcome: "unchanged" } };
  }
  if (deletion.kind === "hand_back") {
    return {
      documentId: doc.id,
      result: {
        path,
        outcome: "accepted",
        revision: deletion.revision,
        body: (await revisionBody(db, doc.id, deletion.revision)) ?? "",
      },
    };
  }
  await db
    .update(memoryDocuments)
    .set({ state: deletion.to })
    .where(eq(memoryDocuments.id, doc.id));
  return {
    result: { path, outcome: "deleted" },
    row: { ...doc, state: deletion.to },
  };
}

/**
 * Whether what the session has at a path is a copy of this file: it was handed
 * the file, or wrote it. One of the same path made since its own was deleted
 * or moved away is another.
 */
async function wasHanded(
  db: Database,
  sessionId: string,
  documentId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ handed: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM memory_mounts h
          JOIN attempts a ON a.id = h.attempt_id
          WHERE h.document_id = ${documentId}::uuid
            AND a.session_id = ${sessionId}::uuid)
        OR EXISTS (SELECT 1 FROM memory_revisions r
          WHERE r.document_id = ${documentId}::uuid
            AND r.author_session_id = ${sessionId}::uuid) AS handed`),
  );
  return row?.handed === true;
}

/**
 * The path a new file is written at: its own, or one beside it when a file
 * put there since this session was handed the folder has the name and says
 * something else. That is the numbered file that says the same already, or
 * else the first number neither the folder nor `asked`, what the request
 * names, has: a file refused stays the session's under its name. A file this
 * session wrote itself, whose answer it lost, is no other's, and one whose
 * name has no room for a number is merged as an edit is.
 */
async function pathForNew(
  db: Database,
  sessionId: string,
  folder: ReadonlyMap<string, FolderRow>,
  asked: ReadonlySet<string>,
  { path, body }: { path: string; body: string },
): Promise<string> {
  const bodySha256 = sha256(body);
  const other = folder.get(path);
  if (other?.state !== "active" || other.bodySha256 === bodySha256) return path;
  const [own] = await db
    .select({ revision: memoryRevisions.revision })
    .from(memoryRevisions)
    .where(
      and(
        eq(memoryRevisions.documentId, other.id),
        eq(memoryRevisions.revision, other.currentRevision as number),
        eq(memoryRevisions.authorSessionId, sessionId),
      ),
    );
  if (own !== undefined) return path;
  for (const file of folder.values()) {
    const number = Number(/-(\d+)\.md$/.exec(file.path)?.[1]);
    if (
      number >= 2 &&
      file.state === "active" &&
      file.bodySha256 === bodySha256 &&
      file.path === memoryPathBeside(path, number)
    ) {
      return file.path;
    }
  }
  for (let number = 2; ; number += 1) {
    const beside = memoryPathBeside(path, number);
    if (beside === null) return path;
    if (folder.get(beside)?.state !== "active" && !asked.has(beside)) {
      return beside;
    }
  }
}

/** Hands the session a file as a mount does, so that it may change it. */
async function handOver(
  db: Database,
  turn: HarvestTurn,
  file: FolderRow,
): Promise<void> {
  await db
    .insert(memoryMounts)
    .values({
      attemptId: turn.ref.attemptId,
      documentId: file.id,
      revision: file.currentRevision as number,
      path: file.path,
    })
    .onConflictDoNothing();
}

/** The answer for a new file that is kept as `mine`: `path` is another's. */
async function besideAnother(
  db: Database,
  turn: HarvestTurn,
  folder: ReadonlyMap<string, FolderRow>,
  path: string,
  mine: FolderRow,
): Promise<FileOutcome> {
  const theirs = folder.get(path) as FolderRow;
  const revision = theirs.currentRevision as number;
  await handOver(db, turn, theirs);
  return {
    documentId: theirs.id,
    besideId: mine.id,
    result: {
      path,
      outcome: "accepted",
      revision,
      body: (await revisionBody(db, theirs.id, revision)) ?? "",
      beside: { path: mine.path, revision: mine.currentRevision as number },
    },
  };
}

/** The keys of the lines people deleted after `revision`; null when none did. */
async function removedSince(
  db: Database,
  documentId: string,
  revision: number,
): Promise<ReadonlySet<string> | null> {
  const rows = await db
    .select({ removed: memoryRevisions.removed })
    .from(memoryRevisions)
    .where(
      and(
        eq(memoryRevisions.documentId, documentId),
        gt(memoryRevisions.revision, revision),
        isNotNull(memoryRevisions.removed),
      ),
    );
  return rows.length === 0
    ? null
    : new Set(rows.flatMap(({ removed }) => removed?.lines ?? []));
}

async function harvestBody(
  db: Database,
  turn: HarvestTurn,
  folder: ReadonlyMap<string, FolderRow>,
  asked: ReadonlySet<string>,
  file: CheckedMemoryFile & { body: string },
  merge: typeof mergeMemoryLines,
): Promise<FileOutcome> {
  if (turn.whole !== null)
    return refuseFile(db, turn, file.path, file.body, turn.whole);
  const path =
    file.baseRevision === null
      ? await pathForNew(db, turn.ref.sessionId, folder, asked, file)
      : file.path;
  const doc = folder.get(path);
  // Handed to the session and gone since: a person deleted it for good or
  // took it out of the folder, and what the session made of it stays out too.
  if (
    file.baseRevision !== null &&
    (doc === undefined || !(await wasHanded(db, turn.ref.sessionId, doc.id)))
  )
    return refuseFile(db, turn, file.path, file.body, "source_deleted");
  const state = doc?.state ?? "absent";
  let body = file.body;
  let verdict = file.verdict ?? checkMemoryFile({ path, body });
  let base =
    doc === undefined || file.baseRevision === null
      ? null
      : await revisionText(db, doc.id, file.baseRevision);
  // Lines a person deleted since the session was handed the file stay out,
  // and what the session wrote itself is kept.
  const removed =
    doc === undefined || file.baseRevision === null
      ? null
      : await removedSince(db, doc.id, file.baseRevision);
  if (doc !== undefined && removed !== null) {
    const current =
      state === "active" && doc.currentRevision !== null
        ? ((await revisionBody(db, doc.id, doc.currentRevision)) ?? "")
        : "";
    const left = (mine: string) =>
      withoutRemovedLines({
        mine,
        current,
        isRemoved: (text) => removed.has(removedLineKey(doc.id, text)),
      });
    body = left(body);
    if (memoryLineTexts(body).size === 0)
      return refuseFile(db, turn, file.path, file.body, "source_deleted");
    verdict = checkMemoryFile({ path, body });
    // After a revert the text the session was handed is still there.
    base = {
      body: base === null || base.erased ? "" : left(base.body),
      erased: false,
    };
  }
  let unmerged: string[] = [];
  let merged = false;
  // Set when both sessions changed the file too much to be lined up: the
  // folder's file as it stands, which stays.
  let apart: { revision: number; body: string } | undefined;
  const currentRevision = doc?.currentRevision ?? null;
  if (
    doc !== undefined &&
    currentRevision !== null &&
    memoryFileNeedsLineUp({
      path,
      state,
      verdict,
      baseRevision: file.baseRevision,
      currentRevision,
    })
  ) {
    const current = (await revisionBody(db, doc.id, currentRevision)) ?? "";
    const lined = lineUpMemoryFile({
      path,
      mine: body,
      verdict,
      current,
      base,
      active: state === "active",
      merge,
    });
    ({ body, verdict, unmerged, merged } = lined);
    if (lined.apart) apart = { revision: currentRevision, body: current };
  }
  if (verdict.kind === "refused") {
    return {
      ...(await refuseFile(
        db,
        turn,
        file.path,
        body,
        verdict.reason,
        merged ? "merged" : undefined,
      )),
      lines: linesAsWritten(file.body, body, verdict.lines ?? []),
    };
  }
  const bodySha256 = sha256(body);
  const write = memoryHarvestWrite({
    state,
    verdict: verdict.kind,
    apart: apart !== undefined,
    sameBody: doc?.bodySha256 === bodySha256,
  });
  if (write === null) {
    // Its copy still has the deleted lines, or came from no revision: it is
    // handed the file as it is, so that its next change starts from that.
    if (
      doc === undefined ||
      currentRevision === null ||
      (removed === null && file.baseRevision !== null)
    ) {
      return { result: { path: file.path, outcome: "unchanged" } };
    }
    await handOver(db, turn, doc);
    return path === file.path
      ? {
          documentId: doc.id,
          result: {
            path,
            outcome: "accepted",
            revision: currentRevision,
            body: body === file.body ? null : body,
          },
        }
      : besideAnother(db, turn, folder, file.path, doc);
  }
  if (write.written) {
    const full = memoryFolderFull([...folder.values()], doc, bodyBytes(body));
    if (full !== null) return refuseFile(db, turn, file.path, body, full);
  }
  // The turn's sources and the file's before it: what is in it came from both.
  const sources = unionSourceSets(
    turn.sources,
    sourceSetOf(doc?.sources ?? null),
  );
  if (sources === null) {
    return refuseFile(db, turn, file.path, body, "sources_overflow");
  }
  const stored = storedSourceSet(sources);

  let documentId = doc?.id;
  if (documentId === undefined) {
    documentId = randomUUID();
    // Held until its first revision is in: an active row needs one.
    await db.insert(memoryDocuments).values({
      id: documentId,
      workspaceId: turn.workspaceId,
      scope: "folder",
      agentId: turn.ref.agentId,
      folderId: turn.folderId,
      path,
      state: "quarantined",
    });
  }
  const revision = (doc?.lastRevision ?? 0) + 1;
  await db.insert(memoryRevisions).values({
    documentId,
    revision,
    title: path,
    body,
    bodySha256,
    scanStatus: write.clean ? "clean" : "quarantined",
    authorSessionId: turn.ref.sessionId,
    authorTurnId: turn.ref.turn,
    sources: stored,
    unmerged: unmerged.length > 0 ? unmerged : null,
    adoptedAt: write.clean ? new Date() : null,
  });
  await db
    .update(memoryDocuments)
    .set({
      ...staysIn(doc),
      state: write.to,
      ...(write.written ? { currentRevision: revision } : {}),
    })
    .where(eq(memoryDocuments.id, documentId));
  if (
    write.written &&
    path === MEMORY_INDEX_PATH &&
    turn.row.sources !== null
  ) {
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
            sources: turn.row.sources as StoredSourceSet,
          })),
        )
        .onConflictDoNothing();
    }
  }
  const kept: FolderRow = {
    id: documentId,
    folderId: turn.folderId,
    path,
    state: write.to,
    currentRevision: write.written ? revision : (doc?.currentRevision ?? null),
    bodySha256: write.written ? bodySha256 : (doc?.bodySha256 ?? null),
    bytes: write.written ? bodyBytes(body) : (doc?.bytes ?? null),
    sources: write.written ? stored : (doc?.sources ?? null),
    lastRevision: revision,
  };
  if (apart !== undefined) {
    // Recorded as not taken, under the hash of the revision held apart.
    await refuseFile(db, turn, path, body, "size", "held_apart");
    return {
      row: kept,
      documentId,
      result: {
        path,
        outcome: "refused",
        reason: "size",
        merged: true,
        held: revision,
        current: apart,
      },
    };
  }
  if (write.clean && path !== file.path) {
    return {
      row: kept,
      ...(await besideAnother(db, turn, folder, file.path, kept)),
    };
  }
  return {
    row: kept,
    documentId,
    result: write.clean
      ? {
          path,
          outcome: "accepted",
          revision,
          body: body === file.body ? null : body,
          ...(unmerged.length > 0 ? { unmerged } : {}),
        }
      : { path: file.path, outcome: "quarantined", revision },
  };
}

/**
 * One file, in a savepoint of its own: a file the database will not take is
 * refused alone, its savepoint goes, and the turn's other files are kept.
 */
async function harvestFileAlone(
  tx: Database,
  turn: HarvestTurn,
  folder: ReadonlyMap<string, FolderRow>,
  asked: ReadonlySet<string>,
  file: CheckedMemoryFile,
  merge: typeof mergeMemoryLines,
): Promise<FileOutcome> {
  const body = file.body;
  try {
    if (file.directory !== turn.directory) {
      return await refuseFile(tx, turn, named(file), body ?? "", "path");
    }
    return await tx.transaction((savepoint) =>
      body === null
        ? harvestDeletion(
            savepoint,
            turn.ref.sessionId,
            folder.get(file.path),
            file.path,
            file.baseRevision,
          )
        : harvestBody(savepoint, turn, folder, asked, { ...file, body }, merge),
    );
  } catch {
    await recordRefusalAlone(tx, {
      workspaceId: turn.workspaceId,
      turn: turn.ref,
      folderId: turn.folderId,
      path: file.path,
      bodySha256: sha256(body ?? ""),
      reason: "check_failed",
    });
    return {
      result: { path: file.path, outcome: "refused", reason: "check_failed" },
    };
  }
}

/**
 * Writes what a turn handed in, in its caller's transaction: the turn judged
 * again, then each file under the folder's lock, then the answer kept for
 * the request sent again.
 */
export async function harvestIn(
  tx: Database,
  ref: MemoryTurnRef,
  files: readonly CheckedMemoryFile[],
  unread: readonly MemoryUnreadFile[],
  merge: typeof mergeMemoryLines,
  deletions: DeletionRecords,
  readers: MemoryReaders,
): Promise<MemoryHarvestResult> {
  const turn = await judgedTurn(tx, ref, [...files, ...unread], readers);
  if ("refused" in turn) return turn;

  // Deleted since the turn was judged.
  if (!(await lockFolderOfLive(tx, ref.agentId))) return { refused: "no_turn" };
  const rows = await folderForWriting(
    tx,
    turn.workspaceId,
    ref.agentId,
    turn.folderId,
  );
  const folder = filesByPath(rows);
  const sorted = [...files].sort((a, b) =>
    named(a) < named(b) ? -1 : named(a) > named(b) ? 1 : 0,
  );
  const request = harvestRequest(ref, sorted, unread);
  const again = await answerAgain(tx, request, sorted, unread);
  if (again !== null) return again;

  const asked = new Set([...sorted, ...unread].map((file) => file.path));
  const results: MemoryHarvestFileResult[] = [];
  const answers: StoredMemoryHarvestAnswer[] = [];
  const deleted: MemoryDeletionRecord["items"] = [];
  const unsaved: Parameters<typeof keepUnsavedFiles>[2][number][] = [];
  const saved: string[] = [];
  for (const file of sorted) {
    const outcome = await harvestFileAlone(
      tx,
      turn,
      folder,
      asked,
      file,
      merge,
    );
    if (outcome.result.outcome === "deleted" && outcome.row !== undefined) {
      deleted.push({
        document_id: outcome.row.id,
        up_to_revision: outcome.row.currentRevision ?? outcome.row.lastRevision,
      });
    }
    if (outcome.row !== undefined) folder.set(outcome.row.path, outcome.row);
    const { result } = outcome;
    if (result.outcome === "refused" || result.outcome === "quarantined") {
      const refused = result.outcome === "refused";
      unsaved.push({
        path: named(file),
        directory: file.directory,
        reason: refused ? result.reason : "held",
        way: !refused
          ? null
          : result.held !== undefined
            ? "held_apart"
            : result.merged
              ? "merged"
              : null,
        lines: outcome.lines ?? [],
      });
    } else saved.push(named(file));
    results.push(answerTo(file, outcome.result));
    answers.push(
      storedMemoryHarvestAnswer(
        outcome.result,
        outcome.documentId,
        outcome.besideId,
      ),
    );
  }
  // A file handed in without its body is recorded as not taken, under the
  // hash and the reason its worker gave.
  for (const file of unread) {
    await recordRefusalAlone(tx, {
      workspaceId: turn.workspaceId,
      turn: ref,
      // A folder that could not be listed is the turn's one line.
      folderId: file.directory === null ? null : turn.folderId,
      path: file.directory === turn.directory ? file.path : named(file),
      bodySha256: file.bodySha256,
      reason: file.reason,
    });
    unsaved.push({
      path: named(file),
      directory: file.directory,
      reason: file.reason,
      way: null,
      lines: [],
    });
    results.push({
      path: named(file),
      outcome: "refused",
      reason: file.reason,
    });
  }
  await keepUnsavedFiles(
    tx,
    {
      ...ref,
      folderIds: turn.row.folderIds ?? [],
      writeFolderId: turn.folderId,
    },
    unsaved,
    saved,
  );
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
  // Outside the files' savepoints: a record that cannot be written fails the
  // whole harvest, and the worker asks again. The turn's own time makes the
  // record of a harvest asked again the same one.
  if (deleted.length > 0) {
    await recordDeletion(tx, deletions, {
      workspace_id: turn.workspaceId,
      kind: "file_deleted",
      at: turn.row.startedAt ?? turn.row.createdAt,
      items: deleted,
    });
  }
  return { files: results };
}
