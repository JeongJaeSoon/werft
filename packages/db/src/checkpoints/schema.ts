import type { ChangedOutput } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions, turns, users } from "../schema.ts";

export const checkpoints = pgTable(
  "checkpoints",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    revision: integer().notNull(),
    manifestRef: text("manifest_ref").notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    // The object store version finalize verified the manifest at; restore
    // reads exactly that one. Null when the deployment stores no versions.
    manifestVersion: text("manifest_version"),
    // Set only by a locked finalize (CheckpointPointer.versionsHeld).
    versionsHeld: boolean("versions_held").notNull().default(false),
    // CheckpointPointer.parentRevision: what a restore falls back along.
    parentRevision: integer("parent_revision"),
    // The transcript total the verified manifest pins, which the session
    // detail judges TRANSCRIPT_LIMIT on. Null for rows committed before it
    // was recorded.
    transcriptBytes: bigint("transcript_bytes", { mode: "number" }),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    committedAt: timestamp("committed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Set by checkpoint garbage collection before it deletes the
    // revision's objects: no restore reaches this revision any more, and a
    // backup leaves it out rather than fail on what is gone.
    collectedAt: timestamp("collected_at", { withTimezone: true }),
    // Set once a collection pass after collected_at deleted every object it
    // found; output usage counts the revision's outputs until then.
    objectsPurgedAt: timestamp("objects_purged_at", { withTimezone: true }),
    // Set when the session's context was given up (start_fresh, a restart)
    // while this revision was its pointer or the fallback base it ran on: no
    // later checkpoint is built on it, and collection keeps what its manifest
    // names all the same, for a context given up is not a record deleted.
    contextRetiredAt: timestamp("context_retired_at", { withTimezone: true }),
    // The attempt's model.
    model: text(),
    // The verified manifest's RuntimeFingerprint, so a launch can pick an
    // image without reading the object store: the engine's own digest of the
    // run config. All four null on rows from before the columns, read as the
    // current image.
    runtimeEngine: text("runtime_engine"),
    runtimeSdkVersion: text("runtime_sdk_version"),
    runtimeCliVersion: text("runtime_cli_version"),
    runtimeProfileSha256: text("runtime_profile_sha256"),
    // The runtime config digest scheme of the image the committing attempt was
    // launched on; null when its launch assumed none, read as scheme 1.
    runtimeProfileScheme: integer("runtime_profile_scheme"),
    // Whether checkpoint_outputs holds what this revision's manifest names
    // under outputs. False on rows committed before it was recorded, whose
    // outputs no figure counts.
    outputsRecorded: boolean("outputs_recorded").notNull().default(false),
    // checkpointOutputsDigest of the manifest's out/ list, recorded with
    // outputs_recorded; null when it names no file or was not recorded.
    outputsDigest: text("outputs_digest"),
    // The out/ files new or changed since the revision right before, by path
    // and digest, which tell whose request a file came of; of a fork's first,
    // all it was given. Null when that revision could not be read, and from
    // before the column.
    changedOutputs: jsonb("changed_outputs").$type<ChangedOutput[]>(),
    // The attempt that committed it; null on rows from before the column.
    attemptId: text("attempt_id"),
    // What the revision changed against the one it was built on, as git
    // counted it at finalize, with checkpoint_file_changes naming the files.
    // All three null when it was not counted: no repository, git failed or
    // ran out of time, the base could not be read, or a row from before.
    // Untracked files count in changed_files only.
    changedFiles: integer("changed_files"),
    linesAdded: integer("lines_added"),
    linesDeleted: integer("lines_deleted"),
    // The first commit of a version 3 manifest's remote base, which a restore
    // fetches from the session's remote: a claim reads it to leave such a
    // session to a worker that can. Null is a version 2 checkpoint, which
    // needs no remote.
    remoteBaseCommit: text("remote_base_commit"),
    // The attached repositories some of that base is of: a claim asks more of
    // the worker then, and hands these out though one could not be fetched
    // before. Null without any.
    remoteBaseAttached: text("remote_base_attached").array(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.revision] }),
    // Revisions whose outputs no figure counts yet, which installation usage
    // reports as incomplete.
    index("checkpoints_outputs_unrecorded_idx")
      .on(table.sessionId)
      .where(
        sql`${table.objectsPurgedAt} IS NULL AND NOT ${table.outputsRecorded}`,
      ),
  ],
);

// One row per API start that gave up the checkpoints an emptied object store
// lost (CHECKPOINT_OBJECTS_LOST=forget, accepted only on a test installation
// whose object store is LocalStack). /readyz and the console count the
// sessions of the rows no owner has closed yet.
export const lostCheckpointNotices = pgTable(
  "lost_checkpoint_notices",
  {
    id: uuid().primaryKey().defaultRandom(),
    forgottenAt: timestamp("forgotten_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Every session whose checkpoints were given up, whether it now waits in
    // recovery_required or kept its state.
    sessionIds: jsonb("session_ids").$type<string[]>().notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: uuid("closed_by").references(() => users.id),
  },
  (table) => [
    check(
      "lost_checkpoint_notices_session_ids_check",
      sql`jsonb_typeof(${table.sessionIds}) = 'array'`,
    ),
    check(
      "lost_checkpoint_notices_closed_check",
      sql`${table.closedBy} IS NULL OR ${table.closedAt} IS NOT NULL`,
    ),
  ],
);

// What `verify-restore` found when it asked, for one checkpoint, whether the
// image set that stays after an image change can restore it. A row binds
// to the manifest it read (`manifest_sha256`), the candidate digests it
// matched against, and the worker image it asked, so a re-pinned manifest or
// another image set is a checkpoint nobody has verified.
// `assert_checkpoint_restore_verified(retained)` is what the deleting migration
// calls with the content ids of the images that stay: every live checkpoint
// needs an `ok` as the latest check of one of them. It locks `checkpoints`
// until the calling transaction ends.
export const checkpointRestoreChecks = pgTable(
  "checkpoint_restore_check",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    sessionId: uuid("session_id").notNull(),
    revision: integer().notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    // sha256 over the candidate digests offered to the restore, sorted.
    candidatesDigest: text("candidates_digest").notNull(),
    imageDigest: text("image_digest").notNull(),
    // The image's own runtime (engine, sdk, cli, digest scheme, restorable
    // schemes) as it printed it.
    imageRuntime: jsonb("image_runtime").$type<unknown>().notNull(),
    outcome: text().$type<"ok" | "mismatch" | "error">().notNull(),
    detail: text(),
    checkedAt: timestamp("checked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "checkpoint_restore_check_checkpoint_fk",
      columns: [table.sessionId, table.revision],
      foreignColumns: [checkpoints.sessionId, checkpoints.revision],
    }),
    check(
      "checkpoint_restore_check_outcome_check",
      sql`${table.outcome} IN ('ok', 'mismatch', 'error')`,
    ),
    index("checkpoint_restore_check_latest_idx").on(
      table.sessionId,
      table.revision,
      table.checkedAt,
    ),
  ],
);

// A workspace bundle verification that passed, remembered so that the
// protected-commits answer does not start git again while nothing the pass
// depended on has changed (CheckpointStore.recordBundleVerdict).
// `verdict_key` names the verifier's version, every bundle of the chain and
// the commit; `prerequisite_revisions` are the checkpoints whose bundles the
// chain builds on. Rows are also deleted by a trigger this file cannot show,
// `checkpoints_forget_bundle_verdicts` (migration checkpoint_bundle_verdicts):
// when a checkpoint row is deleted, collected (`collected_at`) or re-pinned
// (`manifest_ref`, `manifest_sha256`, `manifest_version`), its verdict and
// every verdict that lists it as a prerequisite go.
export const checkpointBundleVerdicts = pgTable(
  "checkpoint_bundle_verdicts",
  {
    sessionId: uuid("session_id").notNull(),
    revision: integer().notNull(),
    verdictKey: text("verdict_key").notNull(),
    prerequisiteRevisions: integer("prerequisite_revisions").array().notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.revision] }),
    foreignKey({
      name: "checkpoint_bundle_verdicts_checkpoint_fk",
      columns: [table.sessionId, table.revision],
      foreignColumns: [checkpoints.sessionId, checkpoints.revision],
    }).onDelete("cascade"),
  ],
);
