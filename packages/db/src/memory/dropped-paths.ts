import {
  MEMORY_DROPPED_MAX_PATHS,
  MEMORY_DROPPED_MORE_MAX,
  MEMORY_HARVEST_PATH_MAX_LENGTH,
} from "@werft-ai/contracts";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memoryDroppedPaths, memoryUnsavedFiles } from "../schema.ts";
import { lockSessionUnlessClosed } from "../sessions/index.ts";
import { lockFolderOfSession } from "./folder.ts";

/** The row that counts, without their paths, the files past the ones named. */
const MORE_PATH = "";

export type DroppedPaths = { paths: string[]; more: number };

/**
 * Adds what an attempt could not tell of its read-write turns' files to what
 * the session keeps for its next attempt: a path kept already is kept once
 * and handed out again, and the count only grows, up to its limit. A path
 * past the limit on paths, or longer than a harvest names, is counted.
 */
export async function recordDroppedPaths(
  db: Database,
  sessionId: string,
  dropped: { paths: readonly string[]; more: number },
): Promise<void> {
  await db.transaction(async (tx) => {
    if (!(await lockFolderOfSession(tx, sessionId))) return;
    if (!(await lockSessionUnlessClosed(tx, sessionId))) return;
    const named = [...new Set(dropped.paths)].filter(
      (path) => path !== MORE_PATH,
    );
    const fit = named.filter(
      (path) => path.length <= MEMORY_HARVEST_PATH_MAX_LENGTH,
    );
    let more = dropped.more + (named.length - fit.length);
    if (fit.length > 0) {
      const kept = new Set(
        (
          await tx
            .update(memoryDroppedPaths)
            .set({ handedAttemptId: null })
            .where(
              and(
                eq(memoryDroppedPaths.sessionId, sessionId),
                inArray(memoryDroppedPaths.path, fit),
              ),
            )
            .returning({ path: memoryDroppedPaths.path })
        ).map((row) => row.path),
      );
      const [counted] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(memoryDroppedPaths)
        .where(
          and(
            eq(memoryDroppedPaths.sessionId, sessionId),
            ne(memoryDroppedPaths.path, MORE_PATH),
          ),
        );
      const room = Math.max(0, MEMORY_DROPPED_MAX_PATHS - (counted?.n ?? 0));
      const fresh = fit.filter((path) => !kept.has(path)).sort();
      const taken = fresh.slice(0, room);
      more += fresh.length - taken.length;
      if (taken.length > 0) {
        await tx
          .insert(memoryDroppedPaths)
          .values(taken.map((path) => ({ sessionId, path })))
          .onConflictDoNothing();
      }
    }
    if (more <= 0) return;
    await tx
      .insert(memoryDroppedPaths)
      .values({
        sessionId,
        path: MORE_PATH,
        more: Math.min(more, MEMORY_DROPPED_MORE_MAX),
      })
      .onConflictDoUpdate({
        target: [memoryDroppedPaths.sessionId, memoryDroppedPaths.path],
        set: {
          more: sql`LEAST(${memoryDroppedPaths.more} + excluded.more, ${MEMORY_DROPPED_MORE_MAX})`,
          handedAttemptId: null,
        },
      });
  });
}

/**
 * Hands everything the session keeps to the attempt that mounts its folder.
 * The rows stay until a turn of that attempt is finalized, so an attempt
 * that ends before its first turn leaves them for the next one, and one that
 * asks again is answered the same.
 */
export async function handDroppedPaths(
  db: Database,
  sessionId: string,
  attemptId: string,
): Promise<DroppedPaths> {
  const rows = await db
    .update(memoryDroppedPaths)
    .set({ handedAttemptId: attemptId })
    .where(eq(memoryDroppedPaths.sessionId, sessionId))
    .returning({
      path: memoryDroppedPaths.path,
      more: memoryDroppedPaths.more,
    });
  return {
    paths: rows
      .filter((row) => row.path !== MORE_PATH)
      .map((row) => row.path)
      .sort(),
    more: rows.reduce((sum, row) => sum + (row.more ?? 0), 0),
  };
}

/** What a finalized turn of the attempt was told, kept no longer. */
export async function clearToldDroppedPaths(
  tx: Database,
  sessionId: string,
  attemptId: string,
): Promise<void> {
  await tx
    .delete(memoryDroppedPaths)
    .where(
      and(
        eq(memoryDroppedPaths.sessionId, sessionId),
        eq(memoryDroppedPaths.handedAttemptId, attemptId),
      ),
    );
}

/** A closed session has no later turn to tell, of these or of `keepUnsavedFiles`. */
export async function forgetDroppedPaths(
  tx: Database,
  sessionId: string,
): Promise<void> {
  await tx
    .delete(memoryDroppedPaths)
    .where(eq(memoryDroppedPaths.sessionId, sessionId));
  await tx
    .delete(memoryUnsavedFiles)
    .where(eq(memoryUnsavedFiles.sessionId, sessionId));
}
