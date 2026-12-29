import {
  type FilesWithheld,
  type ListSessionCheckpointsQuery,
  type ListSessionCheckpointsResponse,
  saidOfWithheld,
} from "@werft-ai/contracts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointHistorySource,
} from "@werft-ai/platform";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import { decodeCheckpointCursor, encodeCheckpointCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  checkpointFileChanges,
  checkpoints,
  sessions,
  turns,
} from "../schema.ts";

/**
 * A session's checkpoints, newest first, each with what it changed against
 * the revision it was built on. One read-only snapshot, so the pointer, the
 * retired threshold and the rows agree. A changed file that `withheldChanges`
 * tells of is counted and not named.
 */
export function createCheckpointHistorySource(
  db: Database,
  withheldChanges: (
    tx: Database,
    sessionId: string,
  ) => Promise<(revision: number, path: string) => FilesWithheld | null>,
): CheckpointHistorySource {
  return {
    async listCheckpoints(sessionId, query: ListSessionCheckpointsQuery) {
      const below =
        query.cursor === undefined
          ? null
          : decodeCheckpointCursor(query.cursor).revision;
      return db.transaction(
        async (tx): Promise<ListSessionCheckpointsResponse | null> => {
          const [session] = await tx
            .select({
              current: sessions.checkpointRevision,
              retiredThrough: sessions.contextResetCheckpointRevision,
            })
            .from(sessions)
            .where(eq(sessions.id, sessionId))
            .limit(1);
          if (session === undefined) return null;
          const rows = await tx
            .select({
              revision: checkpoints.revision,
              parentRevision: checkpoints.parentRevision,
              turnSequence: turns.sequence,
              attemptId: checkpoints.attemptId,
              committedAt: checkpoints.committedAt,
              model: checkpoints.model,
              collectedAt: checkpoints.collectedAt,
              changedFiles: checkpoints.changedFiles,
              linesAdded: checkpoints.linesAdded,
              linesDeleted: checkpoints.linesDeleted,
            })
            .from(checkpoints)
            .leftJoin(turns, eq(turns.id, checkpoints.turnId))
            .where(
              and(
                eq(checkpoints.sessionId, sessionId),
                below === null ? undefined : lt(checkpoints.revision, below),
              ),
            )
            .orderBy(desc(checkpoints.revision))
            .limit(query.limit + 1);
          const page = rows.slice(0, query.limit);
          const counted = page
            .filter((row) => row.changedFiles !== null)
            .map((row) => row.revision);
          const files =
            counted.length === 0
              ? []
              : await tx
                  .select()
                  .from(checkpointFileChanges)
                  .where(
                    and(
                      eq(checkpointFileChanges.sessionId, sessionId),
                      inArray(checkpointFileChanges.revision, counted),
                    ),
                  )
                  .orderBy(
                    asc(checkpointFileChanges.revision),
                    asc(checkpointFileChanges.position),
                  );
          const withheld =
            files.length === 0
              ? () => null
              : await withheldChanges(tx, sessionId);
          const last = page[page.length - 1];
          return {
            session_id: sessionId,
            current_revision: session.current,
            items: page.map((row) => {
              const why: FilesWithheld[] = [];
              const listed = files
                .filter((file) => {
                  if (file.revision !== row.revision) return false;
                  const [reason] = [file.path, file.previousPath].flatMap(
                    (path) =>
                      (path === null ? null : withheld(row.revision, path)) ??
                      [],
                  );
                  if (reason !== undefined) why.push(reason);
                  return reason === undefined;
                })
                .map((file) => ({
                  path: file.path,
                  previous_path: file.previousPath,
                  additions: file.additions,
                  deletions: file.deletions,
                  binary: file.binary,
                  untracked: file.untracked,
                }));
              const reason = saidOfWithheld(why);
              return {
                revision: row.revision,
                parent_revision:
                  row.parentRevision === CHECKPOINT_ROOT_PARENT
                    ? null
                    : row.parentRevision,
                turn_id:
                  row.turnSequence === null ? null : String(row.turnSequence),
                attempt_id: row.attemptId,
                committed_at: row.committedAt.toISOString(),
                model: row.model,
                current: row.revision === session.current,
                retired:
                  session.retiredThrough !== null &&
                  row.revision <= session.retiredThrough,
                collected: row.collectedAt !== null,
                changes:
                  row.changedFiles === null
                    ? null
                    : {
                        files_changed: row.changedFiles,
                        additions: row.linesAdded ?? 0,
                        deletions: row.linesDeleted ?? 0,
                        files: listed,
                        more_files: Math.max(
                          0,
                          row.changedFiles - listed.length,
                        ),
                        withheld:
                          reason === null
                            ? null
                            : { reason, files: why.length },
                      },
              };
            }),
            next_cursor:
              rows.length > query.limit && last !== undefined
                ? encodeCheckpointCursor({ revision: last.revision })
                : null,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },
  };
}
