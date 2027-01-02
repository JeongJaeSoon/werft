/**
 * The checkpoint-object steps of scripts/backup.sh, restore.sh and
 * verify-restore.sh, run on the host against an installation's
 * published ports. See scripts/lib/checkpoint-pins.ts for what each checks.
 *
 *   bun run scripts/lib/checkpoint-pins-cli.ts capture <backup>/objects
 *   bun run scripts/lib/checkpoint-pins-cli.ts repin <backup>/objects [<recorded-dir>]
 *   bun run scripts/lib/checkpoint-pins-cli.ts repin-moved-calls [<backup>/objects]
 *   bun run scripts/lib/checkpoint-pins-cli.ts lost-files
 *   bun run scripts/lib/checkpoint-pins-cli.ts give-up-lost-files <list>
 *   bun run scripts/lib/checkpoint-pins-cli.ts leave-to-purge
 *   bun run scripts/lib/checkpoint-pins-cli.ts plans [--image <worker image> [--record | --restorable-runtimes <file>]] [--read <read-file>]
 *
 * --read names the file verify-rows.ts kept its reads in: what it holds and
 * the store lists as it did is not read again.
 *
 * Environment: DATABASE_URL, S3_BUCKET, AWS_REGION, AWS_ACCESS_KEY_ID,
 * AWS_SECRET_ACCESS_KEY, and AWS_ENDPOINT_URL unless the store is AWS S3
 * itself. Problems go to stderr; exit 1
 * when capture or a repin refuses, 5 when a plan check fails.
 */

import {
  createPostgresCatalogRepositoryStore,
  createPostgresCheckpointStore,
  createPostgresInstallationSettingsStore,
  createWithheldFilesReader,
  LOST_VERSION,
} from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import { createLogger } from "@werft-ai/observability";
import type { CheckpointStore } from "@werft-ai/platform";
import { claudeCheckpointCodec } from "@werft-ai/runtime-claude-codec";
import type { RuntimeFingerprint } from "@werft-ai/runtime-core";
import {
  createCheckpointObjectStore,
  createStorageS3Client,
  describeBucketProtection,
} from "@werft-ai/storage";
import { drizzle } from "drizzle-orm/node-postgres";
import { databaseCatalog } from "../../apps/control-host/src/api/catalog-config.ts";
import {
  API_CHECKPOINT_CODECS,
  assertCheckpointBucketEncryption,
  assertCheckpointBucketProtection,
  createApiCheckpointService,
} from "../../apps/control-host/src/api/checkpoints.ts";
import {
  type ArchiveRow,
  alternateDigests,
  applyArchiveRepin,
  applyRepin,
  backupPath,
  CheckpointPinError,
  type CheckpointRow,
  candidatesDigest,
  captureArchiveObjects,
  captureCheckpointObjects,
  carryUnrestorableManifests,
  claimedSessionOf,
  DELETED_OUTPUTS_SQL,
  describeMismatches,
  type ImageRuntime,
  LEAVE_TO_PURGE_SQL,
  MODEL_CALL_ARCHIVE_ROWS_SQL,
  manifestBindingProblem,
  parseImageRuntime,
  pinnedObjectsOf,
  planArchiveRepin,
  planProblems,
  planRepin,
  planRuntime,
  type RepinnedArchive,
  readIfPresent,
  recordRepinned,
  repinArchiveSql,
  restorableBuildsOf,
  restoreClaims,
  SESSION_ARCHIVE_ROWS_SQL,
  SESSION_POINTERS_SQL,
  type SessionRow,
  sealedMatchesCandidates,
  sessionClaim,
  sha256Hex,
  UNRESTORABLE_SESSIONS_SQL,
  unrestorableRows,
} from "./checkpoint-pins.ts";
import { s3SettingsFromEnv } from "./object-store-cli.ts";
import { listVersions, ReadObjects, severalAtOnce } from "./read-objects.ts";

const EXIT_VERIFY_FAILED = 5;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const argv = process.argv.slice(2);
// Last and on its own, whatever the other options are.
const readAt = argv[0] === "plans" ? argv.indexOf("--read") : -1;
const readFileName = readAt < 0 ? undefined : argv[readAt + 1];
if (readFileName !== undefined && readAt === argv.length - 2) {
  argv.splice(readAt);
}
const [command, objectsDir, imageName, ...extra] = argv;
// Only a run against an image can say whether the image set that stays can
// restore a checkpoint, so only that run is recorded.
const record = extra.length === 1 && extra[0] === "--record";
const restorableFile =
  extra.length === 2 && extra[0] === "--restorable-runtimes"
    ? extra[1]
    : undefined;
if (
  (extra.length > 0 &&
    !((record || restorableFile) && objectsDir === "--image")) ||
  !(
    (command === "capture" && objectsDir && imageName === undefined) ||
    (command === "repin" && objectsDir) ||
    (command === "repin-moved-calls" && imageName === undefined) ||
    (command === "lost-files" && objectsDir === undefined) ||
    (command === "give-up-lost-files" &&
      objectsDir &&
      imageName === undefined) ||
    (command === "leave-to-purge" && objectsDir === undefined) ||
    (command === "plans" && objectsDir === undefined) ||
    (command === "plans" && objectsDir === "--image" && imageName)
  )
) {
  console.error(
    "usage: checkpoint-pins-cli.ts capture <objects-dir> | repin <objects-dir> [<recorded-dir>] | repin-moved-calls [<objects-dir>] | lost-files | give-up-lost-files <list> | leave-to-purge | plans [--image <worker image> [--record | --restorable-runtimes <file>]] [--read <read-file>]",
  );
  process.exit(2);
}
// The content id is fixed once, before the image runs: a tag moved while the
// check is under way must not leave one image's verdict under another's id.
const image =
  command !== "plans" || imageName === undefined
    ? undefined
    : { name: imageName, id: await imageDigestOf(imageName) };

const s3 = s3SettingsFromEnv();
const bucket = env("S3_BUCKET");
const client = createStorageS3Client({ s3 });
const objects = createCheckpointObjectStore({ bucket, client });
const pool = createEnforcedPool(
  env("DATABASE_URL"),
  createLogger(),
  "checkpoint-pins",
  JOB_POOL_TIMEOUTS,
);
const codecs = API_CHECKPOINT_CODECS;

// A row garbage collection marked is no longer restorable and its objects
// are gone or going: neither backed up nor re-pinned.
async function readRows(): Promise<CheckpointRow[]> {
  const { rows } = await pool.query<{
    manifest_ref: string;
    manifest_sha256: string;
    manifest_version: string | null;
    revision: number;
    session_id: string;
  }>(
    `SELECT session_id, revision, manifest_ref, manifest_sha256, manifest_version
     FROM checkpoints WHERE collected_at IS NULL ORDER BY session_id, revision`,
  );
  return rows.map((row) => ({
    manifestRef: row.manifest_ref,
    manifestSha256: row.manifest_sha256,
    manifestVersion: row.manifest_version,
    revision: Number(row.revision),
    sessionId: row.session_id,
  }));
}

/** Whether the database, of an earlier release maybe, has the table. */
async function hasTable(name: string): Promise<boolean> {
  const { rows } = await pool.query<{ there: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS there",
    [name],
  );
  return rows[0]?.there === true;
}

async function readDeletedOutputs(): Promise<ReadonlySet<string>> {
  if (!(await hasTable("checkpoint_output_expiries"))) return new Set();
  const { rows } = await pool.query<{ object_key: string }>(
    DELETED_OUTPUTS_SQL,
  );
  return new Set(rows.map((row) => row.object_key));
}

async function readArchiveRows(): Promise<ArchiveRow[]> {
  const { rows: sessions } = await pool.query<ArchiveRow>(
    SESSION_ARCHIVE_ROWS_SQL,
  );
  if (!(await hasTable("model_call_archives"))) return sessions;
  const { rows: calls } = await pool.query<ArchiveRow>(
    MODEL_CALL_ARCHIVE_ROWS_SQL,
  );
  return [...sessions, ...calls];
}

async function readUnrestorable(): Promise<Set<string>> {
  const { rows } = await pool.query<{ session_id: string }>(
    UNRESTORABLE_SESSIONS_SQL,
  );
  return new Set(rows.map((row) => row.session_id));
}

function warnOfLostOutputs(step: string, keys: readonly string[]) {
  for (const key of keys) {
    console.error(
      `${step}: warning — output file ${key} is not in the store; nobody can download it, and its session restores without it`,
    );
  }
}

async function capture(dir: string) {
  const rows = await readRows();
  const archiveRows = await readArchiveRows();
  const { lostOutputs, replaced } = await captureCheckpointObjects({
    codecs,
    deletedOutputs: await readDeletedOutputs(),
    objects,
    objectsDir: dir,
    rows,
  });
  const archives = await captureArchiveObjects({
    objects,
    objectsDir: dir,
    rows: archiveRows,
  });
  for (const key of [...replaced, ...archives.replaced]) {
    console.error(
      `capture: warning — ${key} now holds the bytes its row pinned; the bucket's current object differs or is gone`,
    );
  }
  warnOfLostOutputs("capture", lostOutputs);
  console.log(
    JSON.stringify({
      checkpoints: rows.length,
      archives: archiveRows.length,
      replaced: replaced.length + archives.replaced.length,
    }),
  );
}

// With <recorded-dir>, the manifests a run writes are kept there before any
// row names them, and a row an earlier run committed is planned from them.
async function repin(dir: string, recorded: string | undefined) {
  // The restored API refuses to start `locked` on anything less, and holds
  // need Object Lock; better to stop before writing a single manifest.
  const protection = await describeBucketProtection(client, bucket);
  if (protection.versioning !== "Enabled" || !protection.objectLock) {
    throw new Error(
      `bucket ${bucket} has versioning ${protection.versioning} and Object Lock ${protection.objectLock ? "enabled" : "not configured"}; re-pinning needs both`,
    );
  }
  await assertCheckpointBucketEncryption(
    { ...s3, bucket, protection: "locked" },
    { client, warn: () => {} },
  );
  const rows = await readRows();
  const archiveRows = await readArchiveRows();
  const unrestorable = await readUnrestorable();
  const deletedOutputs = await readDeletedOutputs();
  const planned = await planRepin({
    codecs,
    deletedOutputs,
    objects,
    objectsDir: dir,
    ...(recorded === undefined ? {} : { recorded }),
    rows,
    unrestorable,
  });
  const archives = await planArchiveRepin({
    objects,
    rows: archiveRows,
    unrestorable,
  });
  warnOfLostOutputs("repin", [
    ...new Set(planned.flatMap(({ lostOutputs }) => [...lostOutputs])),
  ]);
  if (recorded !== undefined) await recordRepinned(recorded, planned);
  const repinned = await applyRepin({ deletedOutputs, objects, planned });
  await applyArchiveRepin({ objects, planned: archives });
  await carryUnrestorableManifests({
    objects,
    objectsDir: dir,
    rows,
    unrestorable,
  });
  const skipped = unrestorableRows(unrestorable, rows, archiveRows);
  if (skipped.sessions > 0) {
    console.error(
      `repin: skipped ${skipped.sessions} session(s) no restore brings back (being purged, or deleted past their restore days): ${skipped.checkpoints} checkpoint row(s) and ${skipped.archives} archive row(s) stay unpinned for the next purge run to finish`,
    );
  }
  await commitRepin(archives, repinned);
  console.log(
    JSON.stringify({
      checkpoints: repinned.length,
      archives: archives.length,
      skipped,
    }),
  );
}

// The moved files the rows do not name as the store has them: those it holds
// under another version, and those it holds nowhere, with what is wrong.
async function movedFiles() {
  const rows = await readArchiveRows();
  const found: RepinnedArchive[] = [];
  const lost: ArchiveRow[] = [];
  const problems: string[] = [];
  for (const row of rows) {
    const named = await planProblems(objects, [archivedObject(row)]);
    if (named.length === 0) continue;
    try {
      found.push(...(await planArchiveRepin({ objects, rows: [row] })));
    } catch (error) {
      if (!(error instanceof CheckpointPinError)) throw error;
      lost.push(row);
      problems.push(...error.problems);
    }
  }
  return { rows, found, lost, problems };
}

// The moved files alone, on a running installation: a release from before
// model calls were moved recreated LocalStack and left their rows at the
// versions of the bucket before. With a backup's objects, what the bucket
// lacks is first put back from it. Every file is read before the first is
// held, and the rows change together, so a run that stops short is run again.
async function repinMovedFiles(dir: string | undefined) {
  if (dir !== undefined) {
    for (const row of (await movedFiles()).lost) {
      const kept = await readIfPresent(backupPath(dir, row.objectKey));
      if (kept !== undefined && sha256Hex(kept) === row.sha256) {
        await objects.putImmutable(row.objectKey, kept);
      }
    }
  }
  const { rows, found, problems } = await movedFiles();
  if (problems.length > 0) throw new CheckpointPinError(problems);
  await applyArchiveRepin({ objects, planned: found });
  await commitRepin(found, []);
  console.log(
    `${rows.length} moved file(s): ${found.length} put right, ${rows.length - found.length} already right`,
  );
}

const lostLine = (row: ArchiveRow) =>
  `${row.objectKey} ${row.day} ${row.count} ${row.table === "session_event_archives" ? "events" : "calls"}`;

// Marks the lost files the list names, and puts the rows of the others right
// with them, so that the days still there open again. A file lost since the
// list was made refuses the whole of it.
async function giveUpLostFiles(list: string) {
  const listed = new Set((await Bun.file(list).text()).split("\n"));
  const { found, lost } = await movedFiles();
  const unlisted = lost.map(lostLine).filter((line) => !listed.has(line));
  if (unlisted.length > 0) {
    throw new CheckpointPinError(
      unlisted.map((line) => `${line}: lost, and not in the list`),
    );
  }
  await applyArchiveRepin({ objects, planned: found });
  await commitRepin(
    [...found, ...lost.map((row) => ({ row, version: LOST_VERSION }))],
    [],
  );
}

const archivedObject = (row: ArchiveRow) => ({
  bytes: row.bytes,
  key: row.objectKey,
  sha256: row.sha256,
  version: row.versionId,
});

async function commitRepin(
  archives: readonly RepinnedArchive[],
  repinned: Awaited<ReturnType<typeof applyRepin>>,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    for (const { row, version } of archives) {
      const updated = await db.query(repinArchiveSql(row), [
        version,
        row.objectKey,
        row.versionId,
      ]);
      if (updated.rowCount !== 1) {
        throw new Error(
          `the row of ${row.objectKey} in ${row.table} changed while it was re-pinned`,
        );
      }
    }
    for (const row of repinned) {
      const updated = await db.query(
        `UPDATE checkpoints
         SET manifest_sha256 = $3, manifest_version = $4, versions_held = true
         WHERE session_id = $1 AND revision = $2 AND manifest_sha256 = $5`,
        [
          row.sessionId,
          row.revision,
          row.manifestSha256,
          row.manifestVersion,
          row.previousSha256,
        ],
      );
      if (updated.rowCount !== 1) {
        throw new Error(
          `checkpoint ${row.sessionId}@${row.revision} changed while it was re-pinned`,
        );
      }
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

/**
 * What the restored API itself would answer: the startup bucket check, then
 * `getRestorePlan` through the production wiring in `locked` mode for every
 * session pointer, and every object of every ready plan read back by the
 * version the plan names and found held. With an image, each plan is asked
 * for as a worker of that image would ask: its engine build, and the profile
 * digest its code computes from the claim the database's settings give.
 */
async function plans(
  image: { name: string; id: string } | undefined,
): Promise<number> {
  const config = {
    ...s3,
    bucket,
    protection: "locked" as const,
  };
  let failed = 0;
  const fail = (message: string) => {
    failed += 1;
    console.log(`FAIL ${message}`);
  };
  try {
    const found = await describeBucketProtection(client, bucket);
    await assertCheckpointBucketProtection(config);
    await assertCheckpointBucketEncryption(config, { client, warn: () => {} });
    console.log(
      `PASS bucket ${bucket}: ${JSON.stringify(found)}, passes the locked startup check`,
    );
  } catch (error) {
    fail(`bucket ${bucket}: ${(error as Error).message}`);
    return failed;
  }
  // An upgrade asks this of a database its migrations have not reached: one
  // without the table has deleted no output for its age.
  const store: CheckpointStore = createPostgresCheckpointStore(
    drizzle(pool, { schema }),
  );
  if (!(await hasTable("checkpoint_output_expiries"))) {
    delete store.endedOutputs;
  }
  // createApiCheckpoints' own wiring, with the service itself in hand.
  const service = createApiCheckpointService({
    codecs: API_CHECKPOINT_CODECS,
    objectProtection: config.protection,
    objects,
    store,
    withheld: createWithheldFilesReader(drizzle(pool, { schema })),
  });
  const { rows: pointers } = await pool.query<
    SessionRow & {
      manifest_ref: string | null;
      manifest_sha256: string | null;
      manifest_version: string | null;
      revision: number;
    }
  >(SESSION_POINTERS_SQL);
  const earlierKeys = new Map<string, string[]>();
  const claimErrors = new Map<string, string>();
  let imageRuntime: ImageRuntime | undefined;
  if (image !== undefined) {
    // Credentials are resolved to a stand-in: the claim carries a token in
    // their place and the digest reads neither.
    const db = drizzle(pool, { schema });
    const catalog = await databaseCatalog({
      repositories: createPostgresCatalogRepositoryStore(db),
      settings: createPostgresInstallationSettingsStore(db, null),
      credential: () => "verify-restore-reads-no-credential",
      env: process.env,
    });
    const claims: Record<string, unknown> = {};
    for (const pointer of pointers) {
      const session = claimedSessionOf(pointer);
      try {
        claims[pointer.id] = sessionClaim(session, catalog);
        // The configs its restorable checkpoints may have been made under
        // besides the one it runs, as a claim offers them
        // (worker-gateway.ts restoreRuntimesOf).
        const made = restoreClaims(session, catalog);
        for (const [key, claim] of made) claims[key] = claim;
        earlierKeys.set(
          pointer.id,
          made.map(([key]) => key),
        );
      } catch (error) {
        claimErrors.set(pointer.id, (error as Error).message);
      }
    }
    imageRuntime = await readImageRuntime(image.id, claims);
  }
  const restorable =
    restorableFile === undefined || imageRuntime === undefined
      ? []
      : restorableBuildsOf(await Bun.file(restorableFile).text(), imageRuntime);
  // The checkpoints a restore may fall back to carry no plan of their own:
  // the digest they were sealed with must be one the image offers for the
  // session, the way the worker matches it.
  const fallbackVerdict = async (
    row: CheckpointRow,
    target: ImageRuntime,
  ): Promise<
    | { ok: true; offered: string }
    | {
        ok: false;
        outcome: RestoreCheck["outcome"] | "other_build";
        detail: string;
        offered?: string;
      }
  > => {
    const claimError = claimErrors.get(row.sessionId);
    if (claimError !== undefined) {
      return {
        ok: false,
        outcome: "error",
        detail: `no claim for the target image: ${claimError}`,
      };
    }
    const bytes = await objects.get(
      row.manifestRef,
      row.manifestVersion ?? undefined,
    );
    if (bytes === undefined) {
      return {
        ok: false,
        outcome: "error",
        detail: `no manifest at ${row.manifestRef}`,
      };
    }
    const unbound = manifestBindingProblem(bytes, row.manifestSha256);
    if (unbound !== null) {
      return { ok: false, outcome: "error", detail: unbound };
    }
    try {
      const sealed = claudeCheckpointCodec.decode(bytes).runtime;
      const runtime = planRuntime(sealed, target, row.sessionId);
      const alternates = [
        ...new Set(
          alternateDigests(target, [
            row.sessionId,
            ...(earlierKeys.get(row.sessionId) ?? []),
          ]).filter((digest) => digest !== runtime.profileSha256),
        ),
      ];
      const offered = candidatesDigest(runtime, alternates);
      const found = sealedMatchesCandidates(sealed, runtime, alternates);
      if (found.ok) return { ok: true, offered };
      return {
        ok: false,
        outcome: found.kind === "build" ? "other_build" : "mismatch",
        detail: found.detail,
        offered,
      };
    } catch (error) {
      return { ok: false, outcome: "error", detail: (error as Error).message };
    }
  };
  // What `--record` keeps for the gate in migration 0255: one verdict per
  // live checkpoint, bound to the manifest it read.
  const checks: RestoreCheck[] = [];
  const note = (
    session: string,
    revision: number,
    manifestSha256: string | null,
    outcome: RestoreCheck["outcome"],
    detail: string | null,
    offered: string = candidatesDigest(EMPTY_RUNTIME, []),
  ) => {
    if (record && manifestSha256 !== null) {
      checks.push({
        session,
        revision,
        manifestSha256,
        candidates: offered,
        outcome,
        detail,
      });
    }
  };
  const read =
    readFileName === undefined
      ? ReadObjects.none()
      : await ReadObjects.open(readFileName, () =>
          listVersions(client, bucket),
        );
  const deletedOutputs = await readDeletedOutputs();
  const judged = await severalAtOnce("plans", pointers, async (pointer) => {
    const lines: string[] = [];
    const fail = (message: string) => {
      failed += 1;
      lines.push(`FAIL ${message}`);
    };
    const tag = `${pointer.id}@${pointer.revision} plan`;
    if (pointer.manifest_ref === null || pointer.manifest_version === null) {
      fail(`${tag}: pointer has no versioned checkpoints row`);
      return lines;
    }
    const failPlan = (
      message: string,
      outcome: RestoreCheck["outcome"],
      offered?: string,
    ) => {
      fail(message);
      note(
        pointer.id,
        pointer.revision,
        pointer.manifest_sha256,
        outcome,
        message,
        offered,
      );
    };
    // The plan is judged on storage, not on this host's engine build: the
    // runtime asked for is the target image's, or with none the one the
    // manifest was sealed under. A pointer whose version is gone still gets
    // the service's own verdict, so the runtime then comes from whatever the
    // key holds.
    const manifestBytes = await objects.get(
      pointer.manifest_ref,
      pointer.manifest_version,
    );
    const runtimeSource =
      manifestBytes ?? (await objects.get(pointer.manifest_ref));
    if (runtimeSource === undefined) {
      failPlan(
        `${tag}: no manifest at ${pointer.manifest_ref} at all`,
        "error",
      );
      return lines;
    }
    const claimError = claimErrors.get(pointer.id);
    if (claimError !== undefined) {
      failPlan(`${tag}: no claim for the target image: ${claimError}`, "error");
      return lines;
    }
    let runtime: RuntimeFingerprint;
    try {
      runtime = planRuntime(
        claudeCheckpointCodec.decode(runtimeSource).runtime,
        imageRuntime,
        pointer.id,
      );
    } catch (error) {
      failPlan(`${tag}: ${(error as Error).message}`, "error");
      return lines;
    }
    const alternates =
      imageRuntime === undefined
        ? []
        : [
            ...new Set(
              alternateDigests(imageRuntime, [
                pointer.id,
                ...(earlierKeys.get(pointer.id) ?? []),
              ]).filter((digest) => digest !== runtime.profileSha256),
            ),
          ];
    const offered = candidatesDigest(runtime, alternates);
    const pass = (versions: number) => {
      lines.push(
        `PASS ${tag}: ready under locked${image === undefined ? "" : ` for image ${image.name}`}, ${versions} versions read back and held`,
      );
      note(
        pointer.id,
        pointer.revision,
        pointer.manifest_sha256,
        "ok",
        null,
        offered,
      );
      return lines;
    };
    const question = JSON.stringify([
      "plan",
      pointer.id,
      pointer.revision,
      pointer.manifest_ref,
      pointer.manifest_sha256,
      pointer.manifest_version,
      runtime,
      alternates,
      restorable,
    ]);
    const before = read.passed(question);
    if (before !== undefined) return pass(before);
    const result = await service.getRestorePlan({
      runtime,
      ...(alternates.length === 0
        ? {}
        : { alternateProfileSha256s: alternates }),
      ...(restorable.length === 0 ? {} : { restorableRuntimes: restorable }),
      sessionId: pointer.id,
    });
    if (result.status === "incompatible") {
      const message = `${tag}: incompatible with the target image (checkpoint → image): ${describeMismatches(result.mismatches)}`;
      // Sealed on another engine build is another retained image's checkpoint:
      // it is not recorded here, so it stays unchecked until that image has
      // been run, instead of failing for being on the wrong one.
      if (result.mismatches.some(({ field }) => field !== "profileSha256")) {
        fail(message);
      } else failPlan(message, "mismatch", offered);
      return lines;
    }
    if (result.status !== "ready" || manifestBytes === undefined) {
      failPlan(`${tag}: ${JSON.stringify(result)}`, "error", offered);
      return lines;
    }
    const { plan } = result;
    const problems: string[] = [];
    if (plan.manifestVersion !== pointer.manifest_version) {
      problems.push(
        `plan names manifest version ${plan.manifestVersion}, the pointer ${pointer.manifest_version}`,
      );
    }
    const pinned = pinnedObjectsOf(
      plan,
      claudeCheckpointCodec.decode(manifestBytes),
      manifestBytes,
      deletedOutputs,
    );
    problems.push(...(await planProblems(objects, pinned, read)));
    if (problems.length === 0) {
      read.addPassed(question, pinned);
      return pass(pinned.length);
    }
    for (const problem of problems) fail(`${tag}: ${problem}`);
    note(
      pointer.id,
      pointer.revision,
      pointer.manifest_sha256,
      "error",
      problems.join("; "),
      offered,
    );
    return lines;
  });
  for (const line of judged.flat()) console.log(line);
  // The checkpoints a restore may fall back to, which no plan is asked for:
  // each must carry a digest the target image offers for its session.
  // Like the pointers, the rows of a session no restore brings back are not read.
  const unrestorable = await readUnrestorable();
  if (record && imageRuntime !== undefined) {
    const pointed = new Set(
      pointers.map((pointer) => `${pointer.id}@${pointer.revision}`),
    );
    for (const row of await readRows()) {
      if (pointed.has(`${row.sessionId}@${row.revision}`)) continue;
      if (unrestorable.has(row.sessionId)) continue;
      const tag = `${row.sessionId}@${row.revision} fallback`;
      const verdict = await fallbackVerdict(row, imageRuntime);
      if (verdict.ok) {
        console.log(`PASS ${tag}: sealed under a digest the image offers`);
        note(
          row.sessionId,
          row.revision,
          row.manifestSha256,
          "ok",
          null,
          verdict.offered,
        );
      } else if (verdict.outcome === "other_build") {
        // Another build's checkpoint is another retained image's to verify.
        console.log(`SKIP ${tag}: ${verdict.detail}`);
      } else {
        fail(`${tag}: ${verdict.detail}`);
        note(
          row.sessionId,
          row.revision,
          row.manifestSha256,
          verdict.outcome,
          verdict.detail,
          verdict.offered,
        );
      }
    }
  }
  if (record && image !== undefined && imageRuntime !== undefined) {
    await recordChecks(checks, image.id, imageRuntime);
  }
  if (pointers.length === 0) {
    console.error("plans: warning — no session has a checkpoint pointer");
  }
  // What was archived is read by the version its row names.
  const archives = (await readArchiveRows()).filter(
    (row) => row.sessionId === null || !unrestorable.has(row.sessionId),
  );
  const archived = await severalAtOnce("archives", archives, (row) =>
    planProblems(objects, [archivedObject(row)], read),
  );
  for (const [index, problems] of archived.entries()) {
    const tag = `archive ${archives[index]?.objectKey}`;
    for (const problem of problems) fail(`${tag}: ${problem}`);
    if (problems.length === 0) console.log(`PASS ${tag}: read back and held`);
  }
  if (readFileName !== undefined) await read.save(readFileName);
  return failed;
}

type RestoreCheck = {
  candidates: string;
  detail: string | null;
  manifestSha256: string;
  outcome: "ok" | "mismatch" | "error";
  revision: number;
  session: string;
};

// A run that never reached a digest comparison offers none.
const EMPTY_RUNTIME: RuntimeFingerprint = {
  cliVersion: "",
  engine: "",
  profileSha256: "",
  sdkVersion: "",
};

/** The image's content id, which is what a deployment pins and the gate binds to. */
async function imageDigestOf(name: string): Promise<string> {
  const run = async (args: string[]) => {
    const child = Bun.spawn(["docker", ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { out: stdout.trim(), err: stderr.trim(), code };
  };
  const inspect = ["image", "inspect", "--format", "{{.Id}}", name];
  let found = await run(inspect);
  if (found.code !== 0) {
    // `docker run` pulls a missing image, and this check used to rely on it.
    const pulled = await run(["pull", "--quiet", name]);
    if (pulled.code !== 0) {
      throw new Error(`could not pull image ${name}: ${pulled.err}`);
    }
    found = await run(inspect);
  }
  if (found.code !== 0 || !found.out) {
    throw new Error(`could not inspect image ${name}: ${found.err}`);
  }
  return found.out;
}

/**
 * Appends one row per checked checkpoint to `checkpoint_restore_check`. Rows
 * are never updated: the gate reads the latest per checkpoint and manifest.
 */
async function recordChecks(
  checks: readonly RestoreCheck[],
  imageDigest: string,
  runtime: ImageRuntime,
) {
  if (checks.length === 0) return;
  const { profiles: _profiles, ...printed } = runtime;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    for (const check of checks) {
      await db.query(
        `INSERT INTO checkpoint_restore_check
           (session_id, revision, manifest_sha256, candidates_digest, image_digest, image_runtime, outcome, detail)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
        [
          check.session,
          check.revision,
          check.manifestSha256,
          check.candidates,
          imageDigest,
          JSON.stringify(printed),
          check.outcome,
          check.detail,
        ],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
  console.log(
    `recorded ${checks.length} check(s) for image ${imageName} (${imageDigest})`,
  );
}

/**
 * Runs the image's own bun with no network on the claims
 * (apps/worker/src/image-runtime.ts). The image has no label for any of it.
 */
async function readImageRuntime(
  name: string,
  claims: Record<string, unknown>,
): Promise<ImageRuntime> {
  const child = Bun.spawn(
    [
      "docker",
      "run",
      "--rm",
      "-i",
      "--network",
      "none",
      "--entrypoint",
      "bun",
      name,
      "run",
      "apps/worker/src/image-runtime.ts",
    ],
    {
      stdin: new Blob([JSON.stringify(claims)]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `could not read the runtime of image ${name} (exit ${code}): ${stderr.trim()}`,
    );
  }
  return parseImageRuntime(stdout.trim());
}

let exitCode = 0;
try {
  if (command === "capture") await capture(objectsDir as string);
  else if (command === "repin") await repin(objectsDir as string, imageName);
  else if (command === "repin-moved-calls") await repinMovedFiles(objectsDir);
  else if (command === "lost-files") {
    for (const row of (await movedFiles()).lost) console.log(lostLine(row));
  } else if (command === "give-up-lost-files") {
    await giveUpLostFiles(objectsDir as string);
  } else if (command === "leave-to-purge") {
    console.log((await pool.query(LEAVE_TO_PURGE_SQL)).rowCount);
  } else if ((await plans(image)) > 0) exitCode = EXIT_VERIFY_FAILED;
} catch (error) {
  if (error instanceof CheckpointPinError) {
    console.error(`${command}: ${error.message}`);
  } else {
    console.error(`${command}: ${(error as Error).stack ?? String(error)}`);
  }
  exitCode = 1;
} finally {
  await pool.end();
  client.destroy();
}
process.exit(exitCode);
