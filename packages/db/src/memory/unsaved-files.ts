import { MEMORY_TITLE_MAX_LENGTH, memoryShownPath } from "@werft-ai/contracts";
import {
  MEMORY_FOLDER_DIRECTORIES,
  type UnsavedMemoryFile,
  unsavedMemoryTold,
} from "@werft-ai/platform";
import { findSecrets } from "@werft-ai/system";
import { and, eq, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memoryFolders, memoryUnsavedFiles } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Refusals for the folder's room: the attempt's worker keeps the file in its
 * folder, tells its engine so itself and hands it in again after every turn.
 */
const ROOM = ["file_count", "folder_size"] as const;
const forRoom = (reason: string) => ROOM.some((one) => one === reason);

/**
 * The path a refusal row keeps, shown as a notice shows it and cut to the
 * path limit in code points. PostgreSQL text cannot hold the NUL a name may
 * have, nor the lone surrogate: sent as it is, the row would lose its end or
 * be refused whole.
 */
export function refusalPath(path: string): string {
  const kept = [...memoryShownPath(path)];
  return kept.slice(0, MEMORY_TITLE_MAX_LENGTH).join("") || "(empty)";
}

/** The name kept of a file; empty for one that looks like a secret itself. */
function keptName(path: string): string {
  try {
    return findSecrets(path, "file").length > 0 ? "" : refusalPath(path);
  } catch {
    return "";
  }
}

/**
 * Keeps what a turn handed in and was not saved for the session's next turn,
 * and drops what an earlier one left of the files saved now. `directory` is
 * the one a file's worker named, and says which of the turn's folders it is
 * of: of none of them, it is the one the turn writes.
 */
export async function keepUnsavedFiles(
  tx: Database,
  turn: {
    sessionId: string;
    attemptId: string;
    folderIds: readonly string[];
    writeFolderId: string;
  },
  unsaved: readonly (UnsavedMemoryFile & {
    path: string;
    directory: string | null;
  })[],
  saved: readonly string[] = [],
): Promise<void> {
  if (saved.length > 0) {
    await tx
      .delete(memoryUnsavedFiles)
      .where(
        and(
          eq(memoryUnsavedFiles.sessionId, turn.sessionId),
          inArray(memoryUnsavedFiles.path, saved.map(keptName)),
        ),
      );
  }
  if (unsaved.length === 0) return;
  // Locked as a close does, which then finds what is kept here, or has been.
  const open = await tx.execute(sql`SELECT 1 FROM sessions
    WHERE id = ${turn.sessionId}::uuid AND admission_state <> 'closed'
    FOR UPDATE`);
  if (rowsOf(open).length === 0) return;
  const folders = await tx
    .select({ id: memoryFolders.id, kind: memoryFolders.kind })
    .from(memoryFolders)
    .where(inArray(memoryFolders.id, [...turn.folderIds]));
  const rows = new Map(
    unsaved.map(({ path, directory, reason, way, lines }) => {
      const name = keptName(path);
      const folder = folders.find(
        ({ kind }) => MEMORY_FOLDER_DIRECTORIES[kind] === directory,
      );
      return [
        name,
        {
          sessionId: turn.sessionId,
          path: name,
          folderId: folder?.id ?? turn.writeFolderId,
          reason,
          way,
          lines: [...lines],
          attemptId: turn.attemptId,
        },
      ];
    }),
  );
  const again = sql`${memoryUnsavedFiles.attemptId} = excluded.attempt_id
    AND ${inArray(memoryUnsavedFiles.reason, [...ROOM])}
    AND ${inArray(sql`excluded.reason`, [...ROOM])}`;
  await tx
    .insert(memoryUnsavedFiles)
    .values([...rows.values()])
    .onConflictDoUpdate({
      target: [memoryUnsavedFiles.sessionId, memoryUnsavedFiles.path],
      set: {
        folderId: sql`excluded.folder_id`,
        reason: sql`excluded.reason`,
        way: sql`excluded.way`,
        lines: sql`excluded.lines`,
        attemptId: sql`excluded.attempt_id`,
        toldTurn: sql`CASE WHEN ${again} THEN ${memoryUnsavedFiles.toldTurn} END`,
        createdAt: sql`now()`,
      },
    });
}

/**
 * What a turn about to be handed to the attempt is told of the files its
 * session's earlier turns could not save: once each, of the folders this turn
 * reads alone. The turn handed out again is told the same. Null for none.
 */
export async function tellUnsavedFiles(
  tx: Database,
  turn: {
    sessionId: string;
    sequence: number;
    attemptId: string;
    /** The folders it reads. */
    folderIds: readonly string[];
  },
  /** Whether no engine was given the input of the turn `t`. */
  neverGiven: (t: SQL) => SQL,
): Promise<string | null> {
  const ofSession = eq(memoryUnsavedFiles.sessionId, turn.sessionId);
  // A turn that ended before its engine was given the input told nobody.
  await tx
    .update(memoryUnsavedFiles)
    .set({ toldTurn: null })
    .where(
      and(
        ofSession,
        lt(memoryUnsavedFiles.toldTurn, turn.sequence),
        sql`EXISTS (SELECT 1 FROM turns t
          WHERE t.session_id = ${memoryUnsavedFiles.sessionId}
            AND t.sequence = ${memoryUnsavedFiles.toldTurn}
            AND ${neverGiven(sql`t`)})`,
      ),
    );
  await tx
    .delete(memoryUnsavedFiles)
    .where(
      and(
        ofSession,
        lt(memoryUnsavedFiles.toldTurn, turn.sequence),
        sql`NOT (${memoryUnsavedFiles.attemptId} = ${turn.attemptId} AND ${inArray(memoryUnsavedFiles.reason, [...ROOM])})`,
      ),
    );
  if (turn.folderIds.length === 0) return null;
  const files = await tx
    .update(memoryUnsavedFiles)
    .set({ toldTurn: turn.sequence })
    .where(
      and(
        ofSession,
        inArray(memoryUnsavedFiles.folderId, [...turn.folderIds]),
        or(
          isNull(memoryUnsavedFiles.toldTurn),
          eq(memoryUnsavedFiles.toldTurn, turn.sequence),
        ),
      ),
    )
    .returning();
  return unsavedMemoryTold(
    files
      .filter(
        ({ reason, attemptId }) =>
          attemptId !== turn.attemptId || !forRoom(reason),
      )
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map(({ path, reason, way, lines }) => ({
        path: path === "" ? null : path,
        reason,
        way,
        lines,
      })),
  );
}
