import { createHash } from "node:crypto";
import { outputRetentionDaysSchema } from "@werft-ai/contracts";
import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  checkpointOutputExpiries,
  checkpointOutputs,
  sessions,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// When an output may be deleted: a row per object and path it was collected
// at, in checkpoint_output_expiries. An object with no row is never deleted
// for its age, which is how every output collected while no period was chosen
// stays. One is past its end once the ends of all its rows are.

const E = checkpointOutputExpiries;

const LOCK = sql`hashtext('output_retention')`;

/**
 * Held shared by whoever writes or acts on an end, alone by whoever changes
 * the period: a commit that read the old period has written its ends before
 * the change takes ends off, and none is taken off halfway through a mark.
 */
const sharedWithSetting = (tx: Database, workspaceId: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(${LOCK}, hashtext(${workspaceId}))`,
  );

/** See sharedWithSetting. */
export const lockOutputRetention = (tx: Database, workspaceId: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(${LOCK}, hashtext(${workspaceId}))`,
  );

/**
 * The objects in `named` first collected by a checkpoint taken while the
 * session waited for an approval, which lists no outputs to give ends to, and
 * without one yet. Only where the workspace has had a period ever since: its
 * receipts say so, and the minute before the checkpoint counts as since, for
 * a choice not committed yet when it was taken. Any doubt leaves them out.
 * The receipts are read once however many objects there are, and not at all
 * where there is none: MATERIALIZED keeps that read behind the objects found.
 */
const collectedWhileWaiting = (sessionId: string, workspaceId: string) => sql`
  WITH found AS MATERIALIZED (
    SELECT n.key, a.created_at FROM named n JOIN approval_checkpoints a
      ON a.manifest_ref = regexp_replace(n.key, 'outputs/[^/]+$', 'manifest.json')
    WHERE a.session_id = ${sessionId}::uuid AND a.promoted_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM checkpoint_output_expiries e
        WHERE e.session_id = a.session_id AND e.object_key = n.key
      )
  )
  SELECT DISTINCT key FROM found
  WHERE created_at - interval '1 minute' >= coalesce((
    SELECT max(r.created_at) FROM receipts r
    WHERE r.owner_id = ${workspaceId} AND r.operation = 'set_output_retention'
      AND 'null'::jsonb IN (
        coalesce(r.result -> 'output_retention_days_before', 'null'),
        coalesce(r.result -> 'output_retention_days_after', 'null')
      )
  ), '-infinity')`;

/**
 * Gives the outputs a checkpoint collected their ends, by the period the
 * workspace has now. An object is collected by the checkpoint it is stored
 * under, or by the first save after the wait it was stored in; one named
 * again from an earlier checkpoint keeps what it has, but for a path it was
 * not at before, which counts as a new version of that path. Earlier versions
 * of a path then end no sooner than the new one.
 */
async function giveOutputsEnds(
  tx: Database,
  input: {
    sessionId: string;
    workspaceId: string | null;
    /** The directory of the checkpoint; empty for whatever it names. */
    collectedUnder: string;
    outputs: readonly { key: string; paths?: readonly string[] }[];
  },
): Promise<void> {
  const { sessionId, workspaceId } = input;
  if (workspaceId === null || input.outputs.length === 0) return;
  await sharedWithSetting(tx, workspaceId);
  const [workspace] = await tx
    .select({
      days: sql<unknown>`${workspaces.settings} -> 'output_retention_days'`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const days = outputRetentionDaysSchema.safeParse(workspace?.days).data;
  if (days === undefined || days === null) return;
  const named = input.outputs.flatMap(({ key, paths = [] }) =>
    paths.map((path) => ({
      key,
      path: createHash("sha256").update(path).digest("hex"),
      collected: key.startsWith(input.collectedUnder),
    })),
  );
  await tx.execute(sql`
    WITH named AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(named)}::jsonb)
        AS n(key text, path text, collected boolean)
    ), waited AS (${collectedWhileWaiting(sessionId, workspaceId)}
    ), given AS (
      INSERT INTO checkpoint_output_expiries (session_id, object_key, path_sha256, expires_at)
      SELECT ${sessionId}::uuid, n.key, n.path, now() + make_interval(days => ${days}::int)
      FROM named n
      WHERE n.collected OR n.key IN (SELECT key FROM waited) OR EXISTS (
        SELECT 1 FROM checkpoint_output_expiries e
        WHERE e.session_id = ${sessionId}::uuid AND e.object_key = n.key
          AND e.deleted_at IS NULL AND e.expires_at > now()
      )
      ON CONFLICT DO NOTHING
      RETURNING path_sha256, expires_at
    )
    UPDATE checkpoint_output_expiries AS earlier SET expires_at = g.expires_at
    FROM (SELECT DISTINCT path_sha256, expires_at FROM given) AS g
    WHERE earlier.session_id = ${sessionId}::uuid
      AND earlier.path_sha256 = g.path_sha256
      AND earlier.deleted_at IS NULL
      AND earlier.expires_at > now() AND earlier.expires_at < g.expires_at`);
}

// A manifest may name up to DEFAULT_MAX_MANIFEST_OBJECTS objects; one statement
// for all of them would pass PostgreSQL's 65,535 bind parameters.
const OUTPUT_ROWS_PER_INSERT = 5_000;

/**
 * Records the outputs a checkpoint names, each with its end, but for those
 * whose deletion has begun: no figure counts them again.
 */
export async function recordCheckpointOutputs(
  tx: Database,
  input: Omit<Parameters<typeof giveOutputsEnds>[1], "outputs"> & {
    revision: number;
    outputs: readonly {
      key: string;
      bytes: number;
      paths?: readonly string[];
    }[];
  },
): Promise<void> {
  const { outputs, revision, sessionId } = input;
  if (outputs.length === 0) return;
  const deleted = await deletedOutputKeys(tx, sessionId);
  const kept = outputs.filter(({ key }) => !deleted.has(key));
  await giveOutputsEnds(tx, { ...input, outputs: kept });
  for (let start = 0; start < kept.length; start += OUTPUT_ROWS_PER_INSERT) {
    await tx.insert(checkpointOutputs).values(
      kept
        .slice(start, start + OUTPUT_ROWS_PER_INSERT)
        .map(({ key, bytes }) => ({
          sessionId,
          revision,
          objectKey: key,
          bytes,
        })),
    );
  }
}

/** The session's outputs whose deletion has begun, which nothing undoes. */
async function deletedOutputKeys(
  db: Database,
  sessionId: string,
): Promise<ReadonlySet<string>> {
  const rows = await db
    .selectDistinct({ key: E.objectKey })
    .from(E)
    .where(and(eq(E.sessionId, sessionId), isNotNull(E.deletedAt)));
  return new Set(rows.map(({ key }) => key));
}

/**
 * Takes off every end of the workspace's outputs that are still there, those
 * already past included. Returns how many objects lost theirs. The caller
 * holds lockOutputRetention.
 */
export async function takeOffOutputEnds(
  tx: Database,
  workspaceId: string,
): Promise<number> {
  const [row] = rowsOf<{ count: number }>(
    await tx.execute(sql`
      WITH gone AS (
        DELETE FROM checkpoint_output_expiries e USING sessions s
        WHERE e.session_id = s.id AND s.workspace_id = ${workspaceId}::uuid
          AND e.deleted_at IS NULL
        RETURNING e.session_id, e.object_key
      )
      SELECT count(*)::int AS count
      FROM (SELECT DISTINCT session_id, object_key FROM gone) AS objects`),
  );
  return row?.count ?? 0;
}

const pastOrDeleted = sql`bool_or(${E.deletedAt} IS NOT NULL) OR bool_and(${E.expiresAt} <= now())`;

/** The session's outputs past their end; true for one already deleted. */
export async function endedOutputs(
  db: Database,
  sessionId: string,
): Promise<ReadonlyMap<string, boolean>> {
  const rows = await db
    .select({
      key: E.objectKey,
      deleted: sql<boolean>`bool_or(${E.deletedAt} IS NOT NULL)`,
    })
    .from(E)
    .where(eq(E.sessionId, sessionId))
    .groupBy(E.objectKey)
    .having(pastOrDeleted);
  return new Map(rows.map(({ key, deleted }) => [key, deleted]));
}

/**
 * Marks the session's outputs past their end as deleted, before any of them
 * is, and returns every one marked by now: no checkpoint keeps them. After
 * the session row, as a commit that names outputs again holds it.
 */
export function markEndedOutputs(
  db: Database,
  sessionId: string,
): Promise<ReadonlySet<string>> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("no key update");
    if (session?.workspaceId) {
      await sharedWithSetting(tx, session.workspaceId);
      const ended = tx
        .select({ key: E.objectKey })
        .from(E)
        .where(eq(E.sessionId, sessionId))
        .groupBy(E.objectKey)
        .having(pastOrDeleted);
      await tx
        .update(E)
        .set({ deletedAt: sql`now()` })
        .where(
          and(
            eq(E.sessionId, sessionId),
            isNull(E.deletedAt),
            inArray(E.objectKey, ended),
          ),
        );
    }
    return deletedOutputKeys(tx, sessionId);
  });
}

/** Once their objects are gone: no figure counts them any more. */
export async function recordOutputsPurged(
  db: Database,
  sessionId: string,
  keys: ReadonlySet<string>,
): Promise<void> {
  const named = sql`(SELECT jsonb_array_elements_text(${JSON.stringify([...keys])}::jsonb))`;
  await db.transaction(async (tx) => {
    await tx
      .delete(checkpointOutputs)
      .where(
        and(
          eq(checkpointOutputs.sessionId, sessionId),
          sql`${checkpointOutputs.objectKey} IN ${named}`,
        ),
      );
    await tx
      .update(E)
      .set({ purgedAt: sql`now()` })
      .where(
        and(
          eq(E.sessionId, sessionId),
          isNull(E.purgedAt),
          isNotNull(E.deletedAt),
          sql`${E.objectKey} IN ${named}`,
        ),
      );
  });
}

/** Sessions that may have an output to delete, or one not deleted yet. */
export const mayHaveEndedOutputs = (db: Database) =>
  inArray(
    sessions.id,
    db
      .select({ id: E.sessionId })
      .from(E)
      .where(and(isNull(E.purgedAt), lte(E.expiresAt, sql`now()`))),
  );
