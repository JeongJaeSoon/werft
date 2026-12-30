import { randomUUID } from "node:crypto";
import {
  type AgentId,
  MEMORY_HARVEST_WHOLE_TURN_PATH,
  MEMORY_TITLE_MAX_LENGTH,
  type MemoryAccess,
  type MemoryHarvestRefusalReason,
  type MemoryHarvestTurnRefusal,
  memoryPathBeside,
  memoryShownPath,
} from "@werft-ai/contracts";
import {
  bodyBytes,
  type CheckedMemoryFile,
  checkMemoryFile,
  type DeletionRecords,
  followMemoryLines,
  hiddenMemoryLines,
  hidesMemoryLine,
  lineUpMemoryFile,
  MarkedLines,
  MEMORY_FOLDER_DIRECTORIES,
  MEMORY_INDEX_PATH,
  type MemoryDeletionRecord,
  type MemoryFolderDirectory,
  type MemoryHarvestFileResult,
  type MemoryHarvestResult,
  type MemoryLine,
  type MemoryTurnRef,
  type MemoryUnreadFile,
  memoryBodyOf,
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
  shownMemoryBody,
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
import { TurnCopies } from "./harvest-copies.ts";
import { NONE_HIDDEN, saveLineSessions } from "./line-sessions.ts";
import type { MemoryReaders } from "./readers.ts";

/**
 * A file's first answer, for its request sent again. What it hands back of
 * the file is read from the revisions as they are: of a file a person
 * purged since, or a revision whose text a person erased, nothing is, and
 * neither is a line hidden by now.
 */
async function answeredAgain(
  tx: Database,
  copies: TurnCopies,
  file: CheckedMemoryFile,
  kept: StoredMemoryHarvestAnswer,
): Promise<MemoryHarvestFileResult> {
  const path = file.path;
  if (kept.outcome === "accepted") {
    const { documentId: id, revision } = kept;
    await copies.note(tx, { id, path, revision });
  }
  if (kept.outcome === "accepted" && kept.beside !== undefined) {
    const theirs = await copies.shown(tx, kept.documentId, kept.revision);
    // The file that has the name is gone since: so it is from the session's
    // folder. The one kept beside it is handed out with the next mount.
    if (theirs == null) return { path, outcome: "deleted" };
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
    const shown = await copies.shown(tx, kept.documentId, kept.revision);
    if (shown === null) return { path, outcome: "deleted" };
    if (file.body === null) {
      // A deletion that was not carried out: purged since, the file is gone
      // as the session left it.
      return shown === undefined
        ? { path, outcome: "unchanged" }
        : {
            path,
            outcome: "accepted",
            revision: kept.revision,
            body: shown,
          };
    }
    return {
      path,
      outcome: "accepted",
      revision: kept.revision,
      body: shown === undefined || shown === file.body ? null : shown,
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
        : await copies.shown(tx, apart.documentId, apart.current);
    return {
      path,
      ...refused,
      ...(apart !== undefined && current != null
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
  copies: TurnCopies,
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
      again.push(answerTo(file, await answeredAgain(tx, copies, file, kept)));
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
  /** Whether the file was taken out whole, with nothing of it left to anyone. */
  deleted?: true;
};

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
  turn: HarvestTurn,
  copies: TurnCopies,
  doc: FolderRow | undefined,
  path: string,
  baseRevision: number | null,
): Promise<FileOutcome> {
  const { sessionId } = turn.ref;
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
    const { revision } = deletion;
    const body = await copies.shown(db, doc.id, revision);
    if (body === null) return { result: { path, outcome: "deleted" } };
    await copies.note(db, { ...doc, revision });
    return {
      documentId: doc.id,
      result: { path, outcome: "accepted", revision, body: body ?? "" },
    };
  }
  const result = { path, outcome: "deleted" } as const;
  const standing =
    doc.state === "active" && doc.currentRevision !== null
      ? await copies.lines(
          db,
          doc.id,
          doc.currentRevision,
          (await revisionBody(db, doc.id, doc.currentRevision)) ?? "",
        )
      : [];
  const leftOut = copies.leftOut(doc.id, standing);
  if (hidesMemoryLine(standing, leftOut)) {
    // It took out what it was shown: the rest stays, for whom it is hidden.
    const lines = hiddenMemoryLines(standing, leftOut);
    const row = await writeRevision(db, turn, doc, {
      path,
      lines,
      clean: true,
      sources: doc.sources as StoredSourceSet | null,
    });
    await db
      .update(memoryDocuments)
      .set({ ...staysIn(doc), currentRevision: row.lastRevision })
      .where(eq(memoryDocuments.id, doc.id));
    return { result, row };
  }
  await db
    .update(memoryDocuments)
    .set({ state: deletion.to })
    .where(eq(memoryDocuments.id, doc.id));
  return { result, row: { ...doc, state: deletion.to }, deleted: true };
}

/** Adds the turn's revision of a file; answers the file's row with it current. */
async function writeRevision(
  db: Database,
  turn: HarvestTurn,
  doc: FolderRow,
  text: {
    path: string;
    lines: readonly MemoryLine[];
    clean: boolean;
    sources: StoredSourceSet | null;
    unmerged?: string[];
  },
): Promise<FolderRow> {
  const { clean, lines, sources, unmerged = [] } = text;
  const body = memoryBodyOf(lines);
  const bodySha256 = sha256(body);
  const revision = doc.lastRevision + 1;
  await db.insert(memoryRevisions).values({
    documentId: doc.id,
    revision,
    title: text.path,
    body,
    bodySha256,
    scanStatus: clean ? "clean" : "quarantined",
    authorSessionId: turn.ref.sessionId,
    authorTurnId: turn.ref.turn,
    sources,
    unmerged: unmerged.length > 0 ? unmerged : null,
    adoptedAt: clean ? new Date() : null,
  });
  await saveLineSessions(db, [{ documentId: doc.id, revision, lines }]);
  return {
    ...doc,
    currentRevision: revision,
    bodySha256,
    bytes: bodyBytes(body),
    sources,
    lastRevision: revision,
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
  copies: TurnCopies,
  folder: ReadonlyMap<string, FolderRow>,
  asked: ReadonlySet<string>,
  { path, body }: { path: string; body: string },
): Promise<string> {
  const bodySha256 = sha256(body);
  const other = folder.get(path);
  if (other?.state !== "active") return path;
  // One nothing is shown of is not told of: the new file becomes it.
  const shown = await copies.shownSha256(db, other);
  if (shown === null || shown === bodySha256) return path;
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
      file.path === memoryPathBeside(path, number) &&
      (await copies.shownSha256(db, file)) === bodySha256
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

/** The answer for a new file that is kept as `mine`: `path` is another's. */
async function besideAnother(
  db: Database,
  copies: TurnCopies,
  folder: ReadonlyMap<string, FolderRow>,
  path: string,
  mine: FolderRow,
): Promise<FileOutcome> {
  const theirs = folder.get(path) as FolderRow;
  const revision = theirs.currentRevision as number;
  await copies.note(db, { ...theirs, revision });
  return {
    documentId: theirs.id,
    besideId: mine.id,
    result: {
      path,
      outcome: "accepted",
      revision,
      body: (await copies.shown(db, theirs.id, revision)) ?? "",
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
  copies: TurnCopies,
  folder: ReadonlyMap<string, FolderRow>,
  asked: ReadonlySet<string>,
  file: CheckedMemoryFile & { body: string },
  merge: typeof mergeMemoryLines,
): Promise<FileOutcome> {
  if (turn.whole !== null)
    return refuseFile(db, turn, file.path, file.body, turn.whole);
  const path =
    file.baseRevision === null
      ? await pathForNew(db, turn.ref.sessionId, copies, folder, asked, file)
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
  const currentRevision = doc?.currentRevision ?? null;
  const base =
    doc === undefined || file.baseRevision === null
      ? null
      : await revisionText(db, doc.id, file.baseRevision);
  const linesAt = async (revision: number, body: string) =>
    doc === undefined ? [] : copies.lines(db, doc.id, revision, body);
  // What the folder has there, which a file taken out has no more.
  const current =
    doc !== undefined &&
    currentRevision !== null &&
    (state === "active" || path === MEMORY_INDEX_PATH)
      ? await linesAt(
          currentRevision,
          (await revisionBody(db, doc.id, currentRevision)) ?? "",
        )
      : [];
  const baseLines =
    base === null || base.erased || file.baseRevision === null
      ? null
      : await linesAt(file.baseRevision, base.body);
  // A new file where one is that nothing is shown of becomes that one.
  const joins =
    doc !== undefined &&
    state === "active" &&
    file.baseRevision === null &&
    shownMemoryBody(current, copies.hiddenNow(doc.id)) === null;
  const leftOut =
    doc === undefined
      ? NONE_HIDDEN
      : file.baseRevision === null
        ? copies.hiddenNow(doc.id)
        : copies.leftOut(doc.id, baseLines);
  // From here on the text has the lines its session was not shown, marked.
  const marked = new MarkedLines(leftOut);
  const bare = (text: string) => marked.bare(text);
  let body = marked.putBack(
    joins ? current : (baseLines ?? []),
    file.body,
    merge,
  );
  const check = () => checkMemoryFile({ path, body: bare(body) });
  let verdict = file.verdict ?? check();
  if (body !== file.body && verdict.kind !== "refused") verdict = check();
  let from =
    baseLines === null ? base : { body: marked.body(baseLines), erased: false };
  // Lines a person deleted since the session was handed the file stay out,
  // and what the session wrote itself is kept.
  const removed =
    doc === undefined || file.baseRevision === null
      ? null
      : await removedSince(db, doc.id, file.baseRevision);
  if (doc !== undefined && removed !== null) {
    body = withoutRemovedLines({
      mine: body,
      current: state === "active" ? marked.body(current) : "",
      isRemoved: (text) => removed.has(removedLineKey(doc.id, text)),
    });
    if (memoryLineTexts(marked.unmarked(body)).size === 0)
      return refuseFile(db, turn, file.path, file.body, "source_deleted");
    verdict = check();
    from = { body: "", erased: false };
  }
  let unmerged: string[] = [];
  let merged = false;
  // Set when both sessions changed the file too much to be lined up: the
  // folder's file as it stands, which stays.
  let apart: { revision: number; body: string | null } | undefined;
  if (
    doc !== undefined &&
    currentRevision !== null &&
    memoryFileNeedsLineUp({
      path,
      state,
      verdict,
      baseRevision: joins ? currentRevision : file.baseRevision,
      currentRevision,
    })
  ) {
    const lined = lineUpMemoryFile({
      path,
      mine: body,
      verdict,
      current: marked.body(current),
      base: from,
      active: state === "active",
      merge,
      bare,
    });
    ({ body, verdict, unmerged, merged } = lined);
    unmerged = unmerged.filter((line) => marked.unmarked(line) === line);
    if (lined.apart) {
      apart = {
        revision: currentRevision,
        body: shownMemoryBody(current, copies.hiddenNow(doc.id)),
      };
    }
  }
  const text = bare(body);
  if (verdict.kind === "refused") {
    return refuseFile(
      db,
      turn,
      file.path,
      text,
      verdict.reason,
      merged ? "merged" : undefined,
    );
  }
  const write = memoryHarvestWrite({
    state,
    verdict: verdict.kind,
    apart: apart !== undefined,
    sameBody: doc?.bodySha256 === sha256(text),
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
    await copies.note(db, { ...doc, revision: currentRevision });
    if (path !== file.path) {
      return besideAnother(db, copies, folder, file.path, doc);
    }
    const shown = shownMemoryBody(current, copies.hiddenNow(doc.id));
    return {
      documentId: doc.id,
      result:
        shown === null
          ? { path, outcome: "deleted" }
          : {
              path,
              outcome: "accepted",
              revision: currentRevision,
              body: shown === file.body ? null : shown,
            },
    };
  }
  if (write.written) {
    const full = memoryFolderFull([...folder.values()], doc, bodyBytes(text));
    if (full !== null) return refuseFile(db, turn, file.path, text, full);
  }
  // The turn's sources and the file's before it: what is in it came from both.
  const sources = unionSourceSets(
    turn.sources,
    sourceSetOf(doc?.sources ?? null),
  );
  if (sources === null) {
    return refuseFile(db, turn, file.path, text, "sources_overflow");
  }

  const documentId = doc?.id ?? randomUUID();
  const before: FolderRow = doc ?? {
    id: documentId,
    folderId: turn.folderId,
    path,
    state: "quarantined",
    currentRevision: null,
    bodySha256: null,
    bytes: null,
    sources: null,
    lastRevision: 0,
  };
  if (doc === undefined) {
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
  const lines = followMemoryLines({
    next: marked.read(body),
    current,
    leftOut,
    before: copies.before,
    who: turn.ref.sessionId,
  });
  const written = await writeRevision(db, turn, before, {
    path,
    lines,
    clean: write.clean,
    sources: storedSourceSet(sources),
    unmerged,
  });
  const revision = written.lastRevision;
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
    const fresh = newIndexLines(previous, text);
    if (fresh.length > 0) {
      await db
        .insert(memoryIndexLines)
        .values(
          fresh.map((line) => ({
            documentId,
            lineSha256: sha256(line),
            sources: turn.row.sources as StoredSourceSet,
          })),
        )
        .onConflictDoNothing();
    }
  }
  const kept: FolderRow = {
    ...(write.written ? written : before),
    folderId: turn.folderId,
    path,
    state: write.to,
    lastRevision: revision,
  };
  const copy = { id: documentId, path, revision };
  if (apart !== undefined) {
    // Recorded as not taken, under the hash of the revision held apart.
    await refuseFile(db, turn, path, text, "size", "held_apart");
    const standing = apart.body;
    await copies.note(db, copy, standing === null ? leftOut : undefined);
    return {
      row: kept,
      documentId,
      result: {
        path,
        outcome: "refused",
        reason: "size",
        merged: true,
        ...(standing === null
          ? {}
          : {
              held: revision,
              current: { revision: apart.revision, body: standing },
            }),
      },
    };
  }
  if (!write.clean) {
    await copies.note(db, copy, leftOut);
    return {
      row: kept,
      documentId,
      result: { path: file.path, outcome: "quarantined", revision },
    };
  }
  if (path !== file.path) {
    return {
      row: kept,
      ...(await besideAnother(db, copies, folder, file.path, kept)),
    };
  }
  await copies.note(db, copy);
  const shown = shownMemoryBody(lines, copies.hiddenNow(documentId));
  return {
    row: kept,
    documentId,
    result:
      shown === null
        ? { path, outcome: "deleted" }
        : {
            path,
            outcome: "accepted",
            revision,
            body: shown === file.body ? null : shown,
            ...(unmerged.length > 0 ? { unmerged } : {}),
          },
  };
}

/**
 * One file, in a savepoint of its own: a file the database will not take is
 * refused alone, its savepoint goes, and the turn's other files are kept.
 */
async function harvestFileAlone(
  tx: Database,
  turn: HarvestTurn,
  copies: TurnCopies,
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
            turn,
            copies,
            folder.get(file.path),
            file.path,
            file.baseRevision,
          )
        : harvestBody(
            savepoint,
            turn,
            copies,
            folder,
            asked,
            { ...file, body },
            merge,
          ),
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
  const turn = await judgedTurn(tx, ref, readers);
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
  const copies = await TurnCopies.of(
    tx,
    { ...ref, folderIds: turn.row.folderIds ?? [turn.folderId] },
    rows,
  );
  const again = await answerAgain(tx, copies, request, sorted, unread);
  if (again !== null) return again;
  if (sorted.some(({ body }) => body !== null)) {
    await copies.readBefore(
      tx,
      sorted.map((file) => ({
        ...file,
        documentId: folder.get(file.path)?.id,
      })),
    );
  }

  const asked = new Set([...sorted, ...unread].map((file) => file.path));
  const results: MemoryHarvestFileResult[] = [];
  const answers: StoredMemoryHarvestAnswer[] = [];
  const deleted: MemoryDeletionRecord["items"] = [];
  for (const file of sorted) {
    const outcome = await harvestFileAlone(
      tx,
      turn,
      copies,
      folder,
      asked,
      file,
      merge,
    );
    if (outcome.deleted && outcome.row !== undefined) {
      deleted.push({
        document_id: outcome.row.id,
        up_to_revision: outcome.row.currentRevision ?? outcome.row.lastRevision,
      });
    }
    if (outcome.row !== undefined) folder.set(outcome.row.path, outcome.row);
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
    results.push({
      path: named(file),
      outcome: "refused",
      reason: file.reason,
    });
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
