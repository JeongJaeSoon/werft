import {
  OPEN_PUSH_REQUEST_STATES,
  WAITING_PUSH_INTENT_STATUSES,
  WORKSPACE_BASE_MISSING_SUBTYPE,
} from "@werft-ai/contracts";
import type {
  CheckpointCollectionFences,
  CheckpointCollectionStore,
  CheckpointPointer,
  CheckpointStore,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  checkpointBundleVerdicts,
  checkpoints,
  events,
  lostCheckpointNotices,
  pushIntents,
  pushRequests,
  sessionForks,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import {
  attemptHolds,
  CHECKPOINT_OBJECTS_LOST_REASON,
  hasRestorePoint,
  holdForLostCheckpoints,
  parentRevisionOf,
  readCheckpointPointer,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

export { CHECKPOINT_OBJECTS_LOST_REASON };

/**
 * The checkpoint rows a bundle verdict depends on: its own and those of the
 * checkpoints whose bundles it builds on, in revision order. `rowVersion` is
 * PostgreSQL's `xmin`, the transaction that wrote the row as it now is:
 * every update gives the row another, and so does deleting it and inserting
 * it again, even with the same values. A row lock does not change it.
 */
function verdictRows(
  db: Database,
  input: {
    prerequisiteRevisions: readonly number[];
    revision: number;
    sessionId: string;
  },
) {
  return db
    .select({
      collectedAt: checkpoints.collectedAt,
      manifestSha256: checkpoints.manifestSha256,
      revision: checkpoints.revision,
      rowVersion: sql<string>`${checkpoints}.xmin::text`,
    })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, input.sessionId),
        inArray(checkpoints.revision, [
          input.revision,
          ...input.prerequisiteRevisions,
        ]),
      ),
    )
    .orderBy(asc(checkpoints.revision));
}

/**
 * Which rows there are and which write each one is from, as one comparable
 * string: the same only while none of them was written or replaced. That
 * covers every write the trigger checkpoints_forget_bundle_verdicts fires
 * on, a change later undone included, and others it does not, which only
 * costs a verification made again.
 */
function verdictBasisOf(
  rows: ReadonlyArray<{ revision: number; rowVersion: string }>,
): string {
  return JSON.stringify(rows.map((row) => [row.revision, row.rowVersion]));
}

/**
 * Whether any checkpoint garbage collection has not yet collected exists:
 * one whose objects a restore or a backup still expects in the bucket.
 */
export async function hasUncollectedCheckpoint(db: Database): Promise<boolean> {
  const [row] = await db
    .select({ sessionId: checkpoints.sessionId })
    .from(checkpoints)
    .where(isNull(checkpoints.collectedAt))
    .limit(1);
  return row !== undefined;
}

/** What forgetLostCheckpoints gave up, by session id. */
export type LostCheckpoints = {
  /** Sessions now in recovery_required: their restore point was lost. */
  readonly held: string[];
  /**
   * Sessions that lost checkpoints but keep their state: closed, or with no
   * restore point left among them (retired by start_fresh).
   */
  readonly unchanged: string[];
};

/**
 * Marks every uncollected checkpoint collected, for an operator who has
 * accepted that the object store lost all of them; the caller checks the
 * bucket first. Every session that is not closed and would restore one of
 * them, whatever it was doing, has that pointer retired and waits in
 * recovery_required with its input kept; its open pause or resume receipt
 * fails. Resume and retry_restore refuse, start_fresh goes on without the
 * lost context, close ends the session.
 *
 * `stillLost` is for a caller that cannot have every writer stopped: it is
 * asked once the sessions are locked, when no checkpoint of theirs can commit
 * any more, and false leaves everything as it is. A bucket found empty before
 * the call may hold a checkpoint committed since.
 */
export function forgetLostCheckpoints(
  db: Database,
  now: Date,
  options: { readonly stillLost?: () => Promise<boolean> } = {},
): Promise<LostCheckpoints> {
  return db.transaction(async (tx) => {
    const lost = await tx
      .selectDistinct({ sessionId: checkpoints.sessionId })
      .from(checkpoints)
      .where(isNull(checkpoints.collectedAt));
    if (lost.length === 0) return { held: [], unchanged: [] };
    const ids = lost.map((row) => row.sessionId);
    // A claim locks the signal row before the session, a finalize the
    // session before its checkpoints: this takes them in the same order.
    await tx
      .select({ sessionId: unassignedSessions.sessionId })
      .from(unassignedSessions)
      .where(inArray(unassignedSessions.sessionId, ids))
      .orderBy(asc(unassignedSessions.sessionId))
      .for("update");
    const rows = await tx
      .select()
      .from(sessions)
      .where(inArray(sessions.id, ids))
      .orderBy(asc(sessions.id))
      .for("update");
    if (options.stillLost && !(await options.stillLost())) {
      return { held: [], unchanged: [] };
    }
    await tx
      .update(checkpoints)
      .set({ collectedAt: DB_NOW })
      .where(
        and(
          inArray(checkpoints.sessionId, ids),
          isNull(checkpoints.collectedAt),
        ),
      );
    const held: string[] = [];
    const unchanged: string[] = [];
    for (const session of rows) {
      if (!hasRestorePoint(session) || session.admissionState === "closed") {
        unchanged.push(session.id);
        continue;
      }
      held.push(session.id);
      await holdForLostCheckpoints(tx, session, now);
    }
    return { held, unchanged };
  });
}

/**
 * forgetLostCheckpoints for a start that gives the checkpoints up on its own
 * (CHECKPOINT_OBJECTS_LOST=forget), with the row that keeps the loss in
 * /readyz and on the console until an administrator closes it.
 *
 * Other APIs may be running or starting beside this one, so two things are
 * closed here that the operator command leaves to "run it while the API is
 * down". One start at a time holds the advisory lock: a second waits, then
 * reads what the first left, which is nothing, and records nothing.
 * `stillLost` is the caller's bucket check again, under the session locks
 * (forgetLostCheckpoints): a checkpoint committed after the first look keeps
 * everything. It must be quick, since those locks are held while it runs.
 *
 * forgetLostCheckpoints locks a dispatch signal before its session, and the
 * control paths that clear the signal hold the session first. With the API
 * down that never meets; here it can, so a deadlock victim runs again
 * (transactionWithBindingRetry), `stillLost` included.
 */
export function forgetLostCheckpointsAtStart(
  db: Database,
  now: Date,
  stillLost: () => Promise<boolean>,
): Promise<LostCheckpoints> {
  return transactionWithBindingRetry(db, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('lost_checkpoints_at_start', 0))`,
    );
    const lost = await forgetLostCheckpoints(tx, now, { stillLost });
    const sessionIds = [...lost.held, ...lost.unchanged];
    if (sessionIds.length > 0) {
      await tx.insert(lostCheckpointNotices).values({ sessionIds });
    }
    return lost;
  });
}

/**
 * How many sessions the starts no administrator has closed yet gave up
 * checkpoints for: one row, `n`.
 */
export const OPEN_LOST_CHECKPOINT_SESSIONS_SQL =
  "SELECT COALESCE(SUM(jsonb_array_length(session_ids)), 0)::int AS n FROM lost_checkpoint_notices WHERE closed_at IS NULL";

export interface OpenLostCheckpointNotice {
  readonly id: string;
  readonly forgottenAt: Date;
  /** Sessions whose checkpoints that start gave up. */
  readonly sessions: number;
}

/** The starts no administrator has closed yet, oldest first. */
export async function openLostCheckpointNotices(
  db: Database,
): Promise<OpenLostCheckpointNotice[]> {
  const rows = await db
    .select({
      id: lostCheckpointNotices.id,
      forgottenAt: lostCheckpointNotices.forgottenAt,
      sessionIds: lostCheckpointNotices.sessionIds,
    })
    .from(lostCheckpointNotices)
    .where(isNull(lostCheckpointNotices.closedAt))
    .orderBy(
      asc(lostCheckpointNotices.forgottenAt),
      asc(lostCheckpointNotices.id),
    );
  return rows.map((row) => ({
    id: row.id,
    forgottenAt: row.forgottenAt,
    sessions: row.sessionIds.length,
  }));
}

/**
 * Closes the named notices for the whole installation. One that is already
 * closed keeps who closed it first; an id that names none changes nothing.
 */
export async function closeLostCheckpointNotices(
  db: Database,
  input: { readonly ids: readonly string[]; readonly closedBy: string },
): Promise<void> {
  if (input.ids.length === 0) return;
  await db
    .update(lostCheckpointNotices)
    .set({ closedAt: DB_NOW, closedBy: input.closedBy })
    .where(
      and(
        inArray(lostCheckpointNotices.id, [...input.ids]),
        isNull(lostCheckpointNotices.closedAt),
      ),
    );
}

/**
 * The checkpoint pointer on PostgreSQL, read with the helpers a turn's finalize
 * uses (worker-unit-of-work.ts), so a read judges the fence, the clock and the
 * pointer the same way. The pointer moves only in `finalizeAtomic`.
 */
export function createPostgresCheckpointStore(
  db: Database,
): CheckpointStore & CheckpointCollectionStore {
  return {
    /**
     * The fence judged the way `acquireFence` judges it, for every attempt
     * at once, from one snapshot of the session row and its attempts. A
     * lease that merely ran out is not a lost fence: the attempt may yet
     * heartbeat before the reconciler ends it.
     */
    readCollectionFences(
      sessionId: string,
    ): Promise<CheckpointCollectionFences | null> {
      return db.transaction(
        async (tx) => {
          const [session] = await tx
            .select({
              authRevision: sessions.authRevision,
              executionGeneration: sessions.executionGeneration,
              fallbackRevision: sessions.checkpointFallbackRevision,
              leaseEpoch: sessions.leaseEpoch,
            })
            .from(sessions)
            .where(eq(sessions.id, sessionId))
            .limit(1);
          if (!session) return null;
          const rows = await tx
            .select({
              authRevision: attempts.authRevision,
              executionGeneration: attempts.executionGeneration,
              id: attempts.id,
              leaseEpoch: attempts.leaseEpoch,
              state: attempts.state,
            })
            .from(attempts)
            .where(eq(attempts.sessionId, sessionId));
          const fenced = rows.filter(
            (attempt) => !attemptHolds("collection", session, attempt),
          );
          return {
            executionGeneration: session.executionGeneration,
            fallbackRevision: session.fallbackRevision,
            fencedAttemptIds: new Set(fenced.map((attempt) => attempt.id)),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async readPushPinnedRevisions(sessionId: string): Promise<number[]> {
      // One statement, so one snapshot: an intent turning into a request is
      // a single transaction, and any snapshot sees the revision in one of
      // the two. The collector reads the pointer first and this after.
      const rows = await db
        .select({ revision: pushRequests.checkpointRevision })
        .from(pushRequests)
        .where(
          and(
            eq(pushRequests.sessionId, sessionId),
            inArray(pushRequests.state, [...OPEN_PUSH_REQUEST_STATES]),
          ),
        )
        .union(
          db
            // The where clause leaves no null; the column type cannot say so.
            .select({ revision: sql<number>`${pushIntents.pinnedRevision}` })
            .from(pushIntents)
            .where(
              and(
                eq(pushIntents.sessionId, sessionId),
                eq(pushIntents.status, "pinned"),
                isNotNull(pushIntents.pinnedRevision),
              ),
            ),
        )
        .union(
          // A fork still being copied reads this revision's objects by the
          // versions its request pinned.
          db
            .select({ revision: sessionForks.sourceRevision })
            .from(sessionForks)
            .where(
              and(
                eq(sessionForks.sourceSessionId, sessionId),
                inArray(sessionForks.status, ["requested", "copying"]),
              ),
            ),
        );
      return rows.map((row) => row.revision);
    },

    async readRetiredRevisions(sessionId: string): Promise<number[]> {
      // One statement, so one snapshot. A retired pointer whose objects the
      // store lost is collected by then (forgetLostCheckpoints) and left out:
      // its manifest is gone, and a collection that cannot read what it is
      // to keep skips the whole session.
      const rows = await db
        .select({ revision: checkpoints.revision })
        .from(checkpoints)
        .where(
          and(
            eq(checkpoints.sessionId, sessionId),
            isNull(checkpoints.collectedAt),
            or(
              isNotNull(checkpoints.contextRetiredAt),
              // Retired before the rows were marked: the session row names
              // the last one.
              eq(
                checkpoints.revision,
                db
                  .select({
                    revision: sessions.contextResetCheckpointRevision,
                  })
                  .from(sessions)
                  .where(eq(sessions.id, sessionId)),
              ),
            ),
          ),
        )
        .orderBy(asc(checkpoints.revision));
      return rows.map((row) => row.revision);
    },

    async markCollected(
      sessionId: string,
      options: { keep: readonly number[]; throughRevision: number },
    ): Promise<number> {
      const marked = await db
        .update(checkpoints)
        .set({ collectedAt: DB_NOW })
        .where(
          and(
            eq(checkpoints.sessionId, sessionId),
            lte(checkpoints.revision, options.throughRevision),
            isNull(checkpoints.collectedAt),
            ...(options.keep.length === 0
              ? []
              : [notInArray(checkpoints.revision, [...options.keep])]),
          ),
        )
        .returning({ revision: checkpoints.revision });
      return marked.length;
    },

    async markPurged(
      sessionId: string,
      options: { keep: readonly number[]; throughRevision: number },
    ): Promise<void> {
      // Rows an earlier, failed pass collected are included: this pass
      // listed their directories again and deleted what it found.
      await db
        .update(checkpoints)
        .set({ objectsPurgedAt: DB_NOW })
        .where(
          and(
            eq(checkpoints.sessionId, sessionId),
            lte(checkpoints.revision, options.throughRevision),
            isNotNull(checkpoints.collectedAt),
            isNull(checkpoints.objectsPurgedAt),
            ...(options.keep.length === 0
              ? []
              : [notInArray(checkpoints.revision, [...options.keep])]),
          ),
        );
    },

    async listSessionIds(options: {
      after: string | null;
      limit: number;
    }): Promise<string[]> {
      const rows = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            isNull(sessions.checkpointCollectionSettledAt),
            options.after === null ? undefined : gt(sessions.id, options.after),
          ),
        )
        .orderBy(asc(sessions.id))
        .limit(options.limit);
      return rows.map((row) => row.id);
    },

    async settleCollection(sessionId: string): Promise<boolean> {
      // Closed is final, and a day is past the worker credential's 12 hours
      // (worker-gateway.ts), so no attempt can still write an object here.
      // updated_at is the close at the latest. Without an open push request
      // no pin can be released to free more revisions.
      const settled = await db
        .update(sessions)
        .set({ checkpointCollectionSettledAt: DB_NOW })
        .where(
          and(
            eq(sessions.id, sessionId),
            isNull(sessions.checkpointCollectionSettledAt),
            eq(sessions.admissionState, "closed"),
            // A terminated session is closed while its worker is still going.
            isNull(sessions.executionId),
            lt(sessions.updatedAt, sql`now() - interval '1 day'`),
            sql`NOT EXISTS (SELECT 1 FROM ${pushRequests} WHERE ${pushRequests.sessionId} = ${sessions.id} AND ${inArray(pushRequests.state, [...OPEN_PUSH_REQUEST_STATES])})`,
            // A deferred or pinned intent still becomes a request that
            // pins a revision; the collection is not over while one exists.
            sql`NOT EXISTS (SELECT 1 FROM ${pushIntents} WHERE ${pushIntents.sessionId} = ${sessions.id} AND ${pushIntents.status} IN (${sqlLiterals(WAITING_PUSH_INTENT_STATUSES)}))`,
          ),
        )
        .returning({ id: sessions.id });
      return settled.length > 0;
    },

    readPointer(sessionId: string): Promise<CheckpointPointer | null> {
      // Repeatable read, so the row and the checkpoint it names are read
      // from a single snapshot; read committed takes one per statement.
      return db.transaction(
        async (tx) => {
          const [row] = await tx
            .select({
              id: sessions.id,
              checkpointRevision: sessions.checkpointRevision,
              checkpointCommittedAt: sessions.checkpointCommittedAt,
            })
            .from(sessions)
            .where(eq(sessions.id, sessionId))
            .limit(1);
          return row ? readCheckpointPointer(tx, row) : null;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async checkpointBasis(fence) {
      const [session] = await db
        .select({
          checkpointFallbackRevision: sessions.checkpointFallbackRevision,
          checkpointRestoreAttemptId: sessions.checkpointRestoreAttemptId,
          checkpointRevision: sessions.checkpointRevision,
          contextResetCheckpointRevision:
            sessions.contextResetCheckpointRevision,
          repositoryMode: sessions.repositoryMode,
        })
        .from(sessions)
        .where(eq(sessions.id, fence.sessionId))
        .limit(1);
      if (session === undefined) return null;
      const parent = parentRevisionOf(session, fence.attemptId);
      // Only a light checkpoint can be restored onto a replaced base, so the
      // session's events are read for nothing else.
      const [light] =
        parent === null
          ? []
          : await db
              .select({ revision: checkpoints.revision })
              .from(checkpoints)
              .where(
                and(
                  eq(checkpoints.sessionId, fence.sessionId),
                  eq(checkpoints.revision, parent),
                  isNotNull(checkpoints.remoteBaseCommit),
                ),
              );
      const [replaced] =
        light === undefined
          ? []
          : await db
              .select({ id: events.id })
              .from(events)
              .where(
                and(
                  eq(events.sessionId, fence.sessionId),
                  eq(events.type, "system"),
                  sql`${events.payload}->>'subtype' = ${WORKSPACE_BASE_MISSING_SUBTYPE}`,
                  sql`${events.payload}->>'restored_revision' = ${String(parent)}`,
                ),
              )
              .limit(1);
      return {
        parentRevision: parent,
        repository: session.repositoryMode === "repository",
        ...(replaced === undefined ? {} : { replacedBase: true }),
      };
    },

    async listCheckpoints(
      sessionId: string,
      options: { belowRevision: number; limit: number },
    ): Promise<CheckpointPointer[]> {
      if (options.limit <= 0) return [];
      // Rows are only ever inserted, together with the pointer advance, so
      // everything below a pointer the caller already read is settled.
      const rows = await db
        .select({
          revision: checkpoints.revision,
          manifestRef: checkpoints.manifestRef,
          manifestSha256: checkpoints.manifestSha256,
          manifestVersion: checkpoints.manifestVersion,
          versionsHeld: checkpoints.versionsHeld,
          parentRevision: checkpoints.parentRevision,
          committedAt: checkpoints.committedAt,
          turnSequence: turns.sequence,
        })
        .from(checkpoints)
        .leftJoin(turns, eq(turns.id, checkpoints.turnId))
        .where(
          and(
            eq(checkpoints.sessionId, sessionId),
            lt(checkpoints.revision, options.belowRevision),
          ),
        )
        .orderBy(desc(checkpoints.revision))
        .limit(options.limit);
      return rows.map((row) => ({
        committedAt: row.committedAt,
        manifestRef: row.manifestRef,
        manifestSha256: row.manifestSha256,
        manifestVersion: row.manifestVersion,
        parentRevision: row.parentRevision,
        revision: row.revision,
        versionsHeld: row.versionsHeld,
        turnId: row.turnSequence === null ? null : String(row.turnSequence),
      }));
    },

    async listBundleVerdicts(sessionId: string, revisions: readonly number[]) {
      if (revisions.length === 0) return [];
      return db
        .select({
          key: checkpointBundleVerdicts.verdictKey,
          revision: checkpointBundleVerdicts.revision,
        })
        .from(checkpointBundleVerdicts)
        .where(
          and(
            eq(checkpointBundleVerdicts.sessionId, sessionId),
            inArray(checkpointBundleVerdicts.revision, [...revisions]),
          ),
        );
    },

    async bundleVerdictBasis(input) {
      return verdictBasisOf(await verdictRows(db, input).execute());
    },

    async recordBundleVerdict(input) {
      await db.transaction(async (tx) => {
        // Locked against the writes that withdraw verdicts (the trigger
        // checkpoints_forget_bundle_verdicts): a collection or re-pin of the
        // checkpoint or of one it builds on either committed before this
        // read, or waits and then finds the row written below. One that
        // committed since the verification began shows as another basis:
        // its trigger ran before this verdict existed.
        const rows = await verdictRows(tx, input).for("share");
        const judged = rows.find((row) => row.revision === input.revision);
        const needed = new Set([
          input.revision,
          ...input.prerequisiteRevisions,
        ]);
        if (
          verdictBasisOf(rows) !== input.basis ||
          rows.length !== needed.size ||
          judged === undefined ||
          judged.collectedAt !== null ||
          judged.manifestSha256 !== input.manifestSha256
        ) {
          return;
        }
        await tx
          .insert(checkpointBundleVerdicts)
          .values({
            prerequisiteRevisions: [...input.prerequisiteRevisions],
            revision: input.revision,
            sessionId: input.sessionId,
            verdictKey: input.key,
          })
          .onConflictDoUpdate({
            target: [
              checkpointBundleVerdicts.sessionId,
              checkpointBundleVerdicts.revision,
            ],
            set: {
              prerequisiteRevisions: [...input.prerequisiteRevisions],
              verdictKey: input.key,
              verifiedAt: DB_NOW,
            },
          });
      });
    },

    async listPinnedCommits(sessionId: string, limit: number) {
      if (limit <= 0) return [];
      // An older push of a branch is below the newer one, or no longer there.
      const rows = rowsOf<{ commit: string }>(
        await db.execute(sql`
          SELECT commit FROM (
            SELECT DISTINCT ON (repository_id, ref, state) commit, sent_at
            FROM session_pushes
            WHERE session_id = ${sessionId}
              AND coalesce(nullif(later_answer, 'unconfirmed'), state) <> 'refused'
              AND commit IS NOT NULL AND ref LIKE 'refs/heads/%'
            ORDER BY repository_id, ref, state, sent_at DESC
          ) AS newest
          GROUP BY commit ORDER BY max(sent_at) DESC LIMIT ${limit}`),
      );
      return rows.map((row) => row.commit);
    },
  };
}
