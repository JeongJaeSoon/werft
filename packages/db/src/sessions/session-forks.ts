import {
  SESSION_FORKS_SHOWN,
  type SessionFork,
  type SessionForkedFrom,
} from "@werft-ai/contracts";
import {
  type AcceptSessionResult,
  CHECKPOINT_ROOT_PARENT,
  FORK_REVISION,
  type ForkedCheckpoint,
  forkSessionId,
  publicStatus,
  type SessionForkAsker,
  type SessionForkCleanupStore,
  type SessionForkCopyStore,
  type SessionForkRecord,
  type SessionForkStatus,
  type SessionForkStore,
  type SessionViewer,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  not,
  sql,
} from "drizzle-orm";
import {
  lockSessionWriter,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { runtimeColumns } from "../checkpoints/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  checkpointOutputs,
  checkpoints,
  sessionForks,
  sessions,
} from "../schema.ts";
import { readCheckpointPointer } from "./checkpoint-pointer.ts";
import { sessionCleanedUp, sessionHidingOf } from "./cleanup-hidden.ts";
import { earlierConfigs } from "./legacy-configs.ts";
import { endedOutputs, giveOutputsEnds } from "./output-expiry.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { actionableOfSession } from "./pending-status.ts";
import { routineTitleWithheld } from "./routine-titles.ts";
import { agentIsDeleted } from "./runnable-gates.ts";
import { FORKED_COLUMNS, PARTS_NOT_FORKED } from "./session-state.ts";
import { sessionStateWord } from "./session-state-sql.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

const WAITING_ON_COPY: SessionForkStatus[] = ["requested", "copying"];
// As a finalize writes them: one statement for a manifest's whole list would
// pass PostgreSQL's 65,535 bind parameters.
const OUTPUT_ROWS_PER_INSERT = 5_000;

/** What a fork that opens no session is left with. */
const FAILED = {
  status: "failed" as const,
  // The copies are found by the fork's prefix, not by this.
  copied: null,
  settledAt: DB_NOW,
  updatedAt: DB_NOW,
  firstInput: null,
  origin: null,
};

type ForkRow = typeof sessionForks.$inferSelect;

// The asker's fork and nobody else's: every read and write an opening makes
// names the owner and the person both, whatever the caller before it checked.
const forkOf = (asker: SessionForkAsker, forkId: string) =>
  and(
    eq(sessionForks.id, forkId),
    eq(sessionForks.ownerId, asker.ownerId),
    eq(sessionForks.requestedBy, asker.userId),
  );

async function recordOf(
  tx: Database,
  row: ForkRow,
): Promise<SessionForkRecord> {
  const [source] = await tx
    .select({
      attachedRepositoryIds: sessions.attachedRepositoryIds,
      model: sessions.model,
      releaseId: sessions.agentReleaseId,
      repositoryId: sessions.repositoryId,
    })
    .from(sessions)
    .where(eq(sessions.id, row.sourceSessionId))
    .limit(1);
  return {
    failureReason: row.failureReason,
    firstInput: row.firstInput,
    id: row.id,
    origin: row.origin,
    source: source ?? null,
    sourceRevision: row.sourceRevision,
    sourceSessionId: row.sourceSessionId,
    status: row.status,
  };
}

/**
 * Requests to open a session from another's checkpoint, as whoever asks, the
 * copy pass and checkpoint collection each see them (session_forks).
 */
export function createPostgresSessionForks(
  db: Database,
): SessionForkStore & SessionForkCopyStore & SessionForkCleanupStore {
  return {
    leavesOut: PARTS_NOT_FORKED,

    endedOutputs: (sessionId) => endedOutputs(db, sessionId),

    request(input) {
      const { asker } = input;
      const id = forkSessionId(asker, input.requestKey);
      return db.transaction(async (tx) => {
        const existing = async () => {
          const [row] = await tx
            .select()
            .from(sessionForks)
            .where(eq(sessionForks.id, id))
            .limit(1);
          return row;
        };
        const before = await existing();
        if (before !== undefined) {
          return { outcome: "existing", fork: await recordOf(tx, before) };
        }
        const writer = await lockSessionWriter(tx, {
          principal: input.principal,
          action: "session.submit",
        });
        const [source] = await tx
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.id, input.sourceSessionId),
              eq(sessions.ownerId, asker.ownerId),
            ),
          )
          .limit(1)
          .for("share");
        if (
          source === undefined ||
          (await sessionHidingOf(tx, source.id)) !== null
        ) {
          return { outcome: "not_found" };
        }
        const refused = await writer.refusal(source);
        if (refused !== null) return { outcome: refused };
        if (await agentIsDeleted(tx, source.agentReleaseId)) {
          return { outcome: "agent_deleted" };
        }
        if (source.handedByAgentId !== null) return { outcome: "handed_work" };
        const pointer = hasRestorePoint(source)
          ? await readCheckpointPointer(tx, source)
          : null;
        if (
          pointer === null ||
          pointer.versionsHeld !== true ||
          pointer.manifestVersion == null
        ) {
          return { outcome: "no_checkpoint" };
        }
        const [made] = await tx
          .insert(sessionForks)
          .values({
            id,
            ownerId: asker.ownerId,
            requestKey: input.requestKey,
            sourceSessionId: source.id,
            sourceRevision: pointer.revision,
            sourceManifestRef: pointer.manifestRef,
            sourceManifestSha256: pointer.manifestSha256,
            sourceManifestVersion: pointer.manifestVersion,
            firstInput: input.firstInput,
            requestedBy: asker.userId,
            origin: input.origin ?? null,
          })
          // The same request from another connection got there first.
          .onConflictDoNothing()
          .returning();
        const row = made ?? (await existing());
        if (row === undefined) throw new Error(`Fork ${id} vanished`);
        return {
          outcome: made === undefined ? "existing" : "requested",
          fork: await recordOf(tx, row),
        };
      });
    },

    async find(asker, forkId) {
      const [row] = await db
        .select()
        .from(sessionForks)
        .where(forkOf(asker, forkId))
        .limit(1);
      return row === undefined ? null : recordOf(db, row);
    },

    async refuseOpen(asker, forkId, reason) {
      await db
        .update(sessionForks)
        .set({ ...FAILED, failureReason: reason })
        .where(and(forkOf(asker, forkId), eq(sessionForks.status, "copied")));
    },

    async nextToCopy() {
      const [row] = await db
        .select({
          fork: sessionForks,
          model: checkpoints.model,
          runtimeProfileScheme: checkpoints.runtimeProfileScheme,
        })
        .from(sessionForks)
        .leftJoin(
          checkpoints,
          and(
            eq(checkpoints.sessionId, sessionForks.sourceSessionId),
            eq(checkpoints.revision, sessionForks.sourceRevision),
          ),
        )
        .where(inArray(sessionForks.status, WAITING_ON_COPY))
        // Least recently tried first, so one fork whose copy keeps failing
        // does not keep the others waiting.
        .orderBy(asc(sessionForks.updatedAt), asc(sessionForks.id))
        .limit(1);
      if (row === undefined) return null;
      return {
        id: row.fork.id,
        source: {
          manifestRef: row.fork.sourceManifestRef,
          manifestSha256: row.fork.sourceManifestSha256,
          manifestVersion: row.fork.sourceManifestVersion,
          model: row.model,
          revision: row.fork.sourceRevision,
          runtimeProfileScheme: row.runtimeProfileScheme,
          sessionId: row.fork.sourceSessionId,
        },
      };
    },

    async recordCopy(forkId, outcome) {
      await db
        .update(sessionForks)
        .set(
          outcome.status === "copied"
            ? {
                status: "copied",
                copied: outcome.checkpoint,
                updatedAt: DB_NOW,
              }
            : outcome.status === "pending"
              ? { status: "copying", updatedAt: DB_NOW }
              : {
                  status: "failed",
                  failureReason: outcome.reason,
                  settledAt: DB_NOW,
                  updatedAt: DB_NOW,
                  firstInput: null,
                  origin: null,
                },
        )
        .where(
          and(
            eq(sessionForks.id, forkId),
            inArray(sessionForks.status, WAITING_ON_COPY),
          ),
        );
    },

    async failedUncleaned(limit) {
      const rows = await db
        .select({ id: sessionForks.id })
        .from(sessionForks)
        .where(
          and(
            eq(sessionForks.status, "failed"),
            isNull(sessionForks.cleanedAt),
            // No session row is ever made for a failed fork; this is what
            // keeps a delete away from a session's objects if one were.
            sql`NOT EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions.id} = ${sessionForks.id})`,
          ),
        )
        .orderBy(asc(sessionForks.settledAt), asc(sessionForks.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },

    async markCleaned(forkId) {
      await db
        .update(sessionForks)
        .set({ cleanedAt: DB_NOW, updatedAt: DB_NOW })
        .where(
          and(eq(sessionForks.id, forkId), eq(sessionForks.status, "failed")),
        );
    },
  };
}

/**
 * Ends the forks of the sessions that no session was opened from yet: an
 * owner hid the sessions, whose rows the caller holds.
 */
export async function failForksOf(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  await tx
    .update(sessionForks)
    .set({ ...FAILED, failureReason: "open_refused" })
    .where(
      and(
        inArray(sessionForks.sourceSessionId, [...sessionIds]),
        inArray(sessionForks.status, [...WAITING_ON_COPY, "copied"]),
      ),
    );
}

/** A fork an acceptance may open: copied, and locked until it commits. */
export type CopiedFork = {
  copied: ForkedCheckpoint;
  id: string;
  sourceRevision: number;
  sourceSessionId: string;
};

/** Why an acceptance that names a fork opens nothing. */
type ForkUnopened = Extract<AcceptSessionResult, { outcome: `fork_${string}` }>;

/**
 * The session the asker's fork was copied from, held so its share does not
 * change before the acceptance judges whether they still see it. Undefined
 * when they have no such fork, which lockCopiedFork answers.
 */
export async function lockForkSource(
  tx: Database,
  forkId: string,
  asker: { ownerId: string; userId: string | null },
) {
  const { ownerId, userId } = asker;
  if (userId === null) return undefined;
  const [source] = await tx
    .select({
      id: sessions.id,
      workspaceId: sessions.workspaceId,
      createdByUserId: sessions.createdByUserId,
      createdByApiKeyId: sessions.createdByApiKeyId,
      agentReleaseId: sessions.agentReleaseId,
      staysPrivate: sessions.staysPrivate,
    })
    .from(sessionForks)
    .innerJoin(sessions, eq(sessions.id, sessionForks.sourceSessionId))
    .where(forkOf({ ownerId, userId }, forkId))
    .limit(1)
    .for("share", { of: sessions });
  return source;
}

/**
 * The asker's fork, locked for the acceptance that opens it, or what keeps it
 * from being opened. Its status is null when they have no such fork: one of
 * another person or owner, or a caller with no person behind it. Only a
 * copied fork opens: before that its objects are not all there, and a session
 * made then would name a checkpoint nothing can restore.
 */
export async function lockCopiedFork(
  tx: Database,
  forkId: string,
  asker: { ownerId: string; userId: string | null },
): Promise<CopiedFork | ForkUnopened> {
  const { ownerId, userId } = asker;
  const unopened = (status: SessionForkStatus | null): ForkUnopened => ({
    outcome: "fork_not_copied",
    status,
  });
  if (userId === null) return unopened(null);
  const [row] = await tx
    .select()
    .from(sessionForks)
    .where(forkOf({ ownerId, userId }, forkId))
    .limit(1)
    .for("update");
  if (row === undefined) return unopened(null);
  if (row.status !== "copied" || row.copied === null) {
    return unopened(row.status);
  }
  return {
    copied: row.copied,
    id: row.id,
    sourceRevision: row.sourceRevision,
    sourceSessionId: row.sourceSessionId,
  };
}

/**
 * Makes the session the acceptance just wrote the one the fork was copied
 * for, in the acceptance's transaction: its first checkpoint row, the pointer
 * to it, where it came from, whether guests may see it, and the fork's end.
 *
 * The checkpoint row is the copied manifest's, held like a locked finalize's,
 * with no parent below it. From the source session come what a fork takes of
 * one (`FORKED_COLUMNS`), and the
 * configs its checkpoints were made under with the MCP servers and extensions
 * they ran with, kept as earlier ones so the copied checkpoint still hashes to
 * a digest this session's worker can match. Its MCP servers, platform prompt
 * and extensions stay the ones the acceptance wrote, as for any session
 * started now. The session's execution generation
 * starts at the last one a copied transcript part was written by, so its
 * first launch takes a later one.
 */
export async function openFork(
  tx: Database,
  fork: CopiedFork,
  sessionId: string,
): Promise<void> {
  const { copied } = fork;
  const ofSource = (
    column:
      | typeof checkpoints.remoteBaseCommit
      | typeof checkpoints.remoteBaseAttached,
  ) =>
    sql`(SELECT ${column} FROM ${checkpoints} WHERE ${checkpoints.sessionId} = ${fork.sourceSessionId} AND ${checkpoints.revision} = ${fork.sourceRevision})`;
  const { takenOutputs, ...settled } = {
    ...copied,
    outputs: copied.outputs.map(({ key, bytes }) => ({ key, bytes })),
  };
  await tx.insert(checkpoints).values({
    sessionId,
    revision: FORK_REVISION,
    manifestRef: copied.manifestRef,
    manifestSha256: copied.manifestSha256,
    manifestVersion: copied.manifestVersion,
    versionsHeld: true,
    parentRevision: CHECKPOINT_ROOT_PARENT,
    committedAt: DB_NOW,
    model: copied.model,
    transcriptBytes: copied.transcriptBytes,
    ...runtimeColumns(copied.runtime),
    runtimeProfileScheme: copied.runtimeProfileScheme,
    outputsRecorded: true,
    outputsDigest: copied.outputsDigest,
    changedOutputs: takenOutputs ?? null,
    // The copied manifest keeps the source's remote base, so its row does.
    remoteBaseCommit: ofSource(checkpoints.remoteBaseCommit),
    remoteBaseAttached: ofSource(checkpoints.remoteBaseAttached),
  });
  for (
    let start = 0;
    start < copied.outputs.length;
    start += OUTPUT_ROWS_PER_INSERT
  ) {
    await tx.insert(checkpointOutputs).values(
      copied.outputs
        .slice(start, start + OUTPUT_ROWS_PER_INSERT)
        .map(({ key, bytes }) => ({
          sessionId,
          revision: FORK_REVISION,
          objectKey: key,
          bytes,
        })),
    );
  }
  const [opened] = await tx
    .select({ workspaceId: sessions.workspaceId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  // Its copies are collected here, whatever end their originals had.
  await giveOutputsEnds(tx, {
    sessionId,
    workspaceId: opened?.workspaceId ?? null,
    collectedUnder: "",
    outputs: copied.outputs,
  });
  const columns = getTableColumns(sessions);
  const [source] = await tx
    .select(
      Object.fromEntries(FORKED_COLUMNS.map((name) => [name, columns[name]])),
    )
    .from(sessions)
    .where(eq(sessions.id, fork.sourceSessionId))
    .limit(1);
  await tx
    .update(sessions)
    .set({
      ...source,
      legacyRuntimeConfigs: await earlierConfigs(tx, fork.sourceSessionId),
      forkedFromSessionId: fork.sourceSessionId,
      forkedFromRevision: fork.sourceRevision,
      checkpointRevision: FORK_REVISION,
      checkpointCommittedAt: DB_NOW,
      executionGeneration: copied.generation,
      ...runtimeColumns(copied.runtime),
    })
    .where(eq(sessions.id, sessionId));
  await tx
    .update(sessionForks)
    .set({
      status: "opened",
      settledAt: DB_NOW,
      updatedAt: DB_NOW,
      firstInput: null,
      origin: null,
      // The paths are the checkpoint row's now, which a purge takes.
      copied: settled,
    })
    .where(eq(sessionForks.id, fork.id));
}

/**
 * A session's forks both ways, as `viewer` may read them now. A session the
 * viewer may not read, cleaned up included, is withheld: the source by its
 * id and title, a fork altogether, so neither the list nor its length tells
 * that one is there. Read for a caller only, `viewer`: another session's name
 * is theirs to see, so a read without one carries neither.
 */
export async function forkLinksOf(
  tx: Database,
  sources: Pick<SessionSourceParticipation, "titleDeletedAt">,
  session: {
    id: string;
    ownerId: string;
    forkedFromSessionId: string | null;
    forkedFromRevision: number | null;
  },
  viewer: SessionViewer | undefined,
): Promise<{ forked_from?: SessionForkedFrom | null; forks?: SessionFork[] }> {
  if (viewer === undefined) return {};
  const readable = and(
    eq(sessions.ownerId, session.ownerId),
    sessionVisibleTo(tx, viewer),
    not(sessionCleanedUp(sessions.id)),
  );
  const title = sql<
    string | null
  >`(CASE WHEN ${sources.titleDeletedAt("sessions")} IS NULL AND NOT ${routineTitleWithheld(tx, viewer)} THEN ${sessions.title} END)`;
  const from = session.forkedFromSessionId;
  const [source] =
    from === null
      ? []
      : await tx
          .select({ id: sessions.id, title })
          .from(sessions)
          .where(and(eq(sessions.id, from), readable))
          .limit(1);
  const forks = await tx
    .select({
      id: sessions.id,
      title,
      status: sessions.status,
      awaitingInput: sql<boolean>`exists (${actionableOfSession(tx)})`,
      state: sessionStateWord(tx),
      createdAt: sessions.createdAt,
      revision: sql<number>`${sessions.forkedFromRevision}`,
    })
    .from(sessions)
    .where(and(eq(sessions.forkedFromSessionId, session.id), readable))
    .orderBy(desc(sessions.createdAt), desc(sessions.id))
    .limit(SESSION_FORKS_SHOWN);
  return {
    forked_from:
      from === null || session.forkedFromRevision === null
        ? null
        : {
            session_id: source?.id ?? null,
            title: source?.title ?? null,
            revision: session.forkedFromRevision,
            readable: source !== undefined,
          },
    forks: forks.map((row) => ({
      id: row.id,
      title: row.title,
      status: publicStatus(row.status, row.awaitingInput),
      state: row.state,
      created_at: row.createdAt.toISOString(),
      revision: row.revision,
    })),
  };
}
