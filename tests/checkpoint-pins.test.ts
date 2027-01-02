import {
  afterAll,
  beforeAll,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  MAX_RESTORE_CONFIGS,
  type RuntimeConfig,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import {
  createPostgresCheckpointStore,
  forgetLostCheckpoints,
  LOST_VERSION,
  listSlotHoldingWorkerSessions,
  listUnreleasedLaunchImages,
  listUpgradeSessions,
  SESSION_DEFER_REASON_SQL,
} from "@werft-ai/db";
import { migrate } from "@werft-ai/db/migrate";
import { MIGRATIONS_FOLDER } from "@werft-ai/db/migration-journal";
import { savedInstallationConfig } from "@werft-ai/db/retired-config";
import * as schema from "@werft-ai/db/schema";
import {
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
  testSpecSource,
} from "@werft-ai/db/testing/spec-pins";
import { createLogger } from "@werft-ai/observability";
import {
  type CheckpointPointer,
  createCheckpointCollector,
  createCheckpointService,
  manifestRefFor,
  SESSION_ARCHIVE_PREFIX,
} from "@werft-ai/platform";
import {
  CLAUDE_RUNTIME_FINGERPRINT,
  ClaudeSessionStore,
  claudeCheckpointCodec,
} from "@werft-ai/runtime-claude";
import type {
  CheckpointManifest,
  CheckpointOutput,
  ObjectRef,
  TranscriptRevision,
} from "@werft-ai/runtime-core";
import { storedOutputs } from "@werft-ai/runtime-core";
import { createGitWorkspaceBundleVerifier } from "@werft-ai/storage";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import {
  createGitBundle,
  createGitBundleChain,
  type GitBundleFixture,
} from "@werft-ai/testkit/git-bundle";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { runSessionPurge } from "../apps/control-host/src/cli/session-purge.ts";
import { bucketServer } from "../apps/control-host/src/testing/bucket-server.ts";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import {
  imageClaimFingerprint,
  imageRuntimeOf,
} from "../apps/worker/src/image-runtime.ts";
import { migrationsThrough } from "../packages/db/src/testing/migrations-through.ts";
import {
  type ArchiveRow,
  alternateDigests,
  applyArchiveRepin,
  applyRepin,
  CheckpointPinError,
  type CheckpointRow,
  candidatesDigest,
  captureArchiveObjects,
  captureCheckpointObjects,
  carryUnrestorableManifests,
  claimedSessionOf,
  DELETED_OUTPUTS_SQL,
  describeMismatches,
  LEAVE_TO_PURGE_SQL,
  legacyConfigKey,
  manifestBindingProblem,
  parseImageRuntime,
  pinnedObjectsOf,
  planArchiveRepin,
  planProblems,
  planRepin,
  planRuntime,
  recordRepinned,
  refsOf,
  restoreClaims,
  SESSION_POINTERS_SQL,
  sealedMatchesCandidates,
  sessionClaim,
  sha256Hex,
  UNRESTORABLE_SESSIONS_SQL,
  unrestorableRows,
} from "../scripts/lib/checkpoint-pins.ts";
import { listVersions, ReadObjects } from "../scripts/lib/read-objects.ts";
import { parseRows, verifyRows } from "../scripts/lib/verify-rows.ts";

/**
 * The checkpoint half of scripts/backup.sh → restore.sh, against
 * in-memory versioned stores standing in for the source and the restored
 * bucket, and a directory standing in for the backup's objects/. The compose
 * round trip itself is the E2E recorded on the PR.
 */

const codecs = { [claudeCheckpointCodec.engine]: claudeCheckpointCodec };

const publishId = () => randomUUID().replaceAll("-", "");

type Seeded = { manifest: CheckpointManifest; row: CheckpointRow };

/** One committed checkpoint as a locked finalize leaves it. */
async function seed(
  objects: MemoryCheckpointObjectStore,
  untracked: readonly { path: string; text: string }[] = [],
  workspaceBundle?: GitBundleFixture,
  profileSha256 = "0".repeat(64),
  outputFiles: readonly { path: string; text: string }[] = [],
  at: { sessionId: string; revision: number } = {
    sessionId: randomUUID(),
    revision: 0,
  },
): Promise<Seeded> {
  const { sessionId, revision } = at;
  const attemptId = `attempt-${randomUUID().slice(0, 8)}`;
  const engineSession = `sdk-${sessionId.slice(0, 8)}`;
  const mirror = new ClaudeSessionStore({
    generation: revision + 1,
    objects,
    prefix: `sessions/${sessionId}/mirror`,
  });
  const root = { projectKey: "-workspace", sessionId: engineSession };
  await mirror.append(root, [
    { type: "user", uuid: randomUUID(), message: { content: "hi" } },
  ]);
  await mirror.append({ ...root, subpath: "agents/a" }, [
    { type: "user", uuid: randomUUID(), message: { content: "sub" } },
  ]);
  const captured = await mirror.captureTranscripts(engineSession);
  if (captured === null) throw new Error("not captured");
  const withVersion = async <T extends ObjectRef>(ref: T): Promise<T> => ({
    ...ref,
    version: (await objects.head(ref.key))?.version,
  });
  const pin = async (revision: TranscriptRevision) => ({
    ...revision,
    parts: await Promise.all(revision.parts.map(withVersion)),
  });
  const manifestRef = manifestRefFor(
    sessionId,
    revision,
    attemptId,
    publishId(),
  );
  const prefix = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
  const bundle =
    workspaceBundle ?? (await createGitBundle({ message: sessionId }));
  const bundlePut = await objects.putImmutable(
    `${prefix}workspace.bundle`,
    bundle.bytes,
  );
  const files = [];
  for (const file of untracked) {
    const bytes = new TextEncoder().encode(file.text);
    const key = `${prefix}untracked/${file.path}`;
    const put = await objects.putImmutable(key, bytes);
    files.push({
      bytes: bytes.byteLength,
      key,
      path: file.path,
      sha256: sha256Hex(bytes),
      ...(put.outcome === "created" ? { version: put.version } : {}),
    });
  }
  const outputs: CheckpointOutput[] = [];
  for (const file of outputFiles) {
    const bytes = new TextEncoder().encode(file.text);
    const digest = sha256Hex(bytes);
    const key = `${prefix}outputs/${digest}`;
    const put = await objects.putImmutable(key, bytes);
    outputs.push({
      bytes: bytes.byteLength,
      key,
      path: file.path,
      sha256: digest,
      ...(put.outcome === "created" ? { version: put.version } : {}),
    });
  }
  // An omitted output is listed but has no object to back up.
  if (outputs.length > 0) {
    outputs.push({
      bytes: 1 << 30,
      omitted: "too_large",
      path: "out/huge.bin",
    });
  }
  const manifest: CheckpointManifest = {
    createdAt: new Date(0).toISOString(),
    cwd: "/workspace",
    engine: "claude",
    resume: engineSession,
    revision,
    runtime: { ...CLAUDE_RUNTIME_FINGERPRINT, profileSha256 },
    ...(outputs.length === 0 ? {} : { outputs }),
    sessionId,
    transcripts: {
      root: await pin(captured.root),
      subagents: Object.fromEntries(
        await Promise.all(
          Object.entries(captured.subagents).map(
            async ([subpath, revision]) => [subpath, await pin(revision)],
          ),
        ),
      ),
    },
    version: 2,
    workspace: {
      bundle: {
        bytes: bundle.bytes.byteLength,
        key: `${prefix}workspace.bundle`,
        sha256: bundle.sha256,
        ...(bundlePut.outcome === "created"
          ? { version: bundlePut.version }
          : {}),
      },
      gitCommit: bundle.commit,
      untracked: files,
    },
  };
  const sealed = claudeCheckpointCodec.encode(manifest);
  const put = await objects.putImmutable(manifestRef, sealed.bytes);
  if (put.outcome !== "created" || put.version === undefined) {
    throw new Error("manifest not created");
  }
  return {
    manifest,
    row: {
      manifestRef,
      manifestSha256: sealed.sha256,
      manifestVersion: put.version,
      revision,
      sessionId,
    },
  };
}

/** `aws s3 sync s3://bucket dir`: every key's current bytes. */
async function syncDown(objects: MemoryCheckpointObjectStore, dir: string) {
  for (const key of objects.keys()) {
    const bytes = await objects.get(key);
    if (bytes === undefined) continue;
    const path = join(dir, key);
    await Bun.write(path, bytes);
  }
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

/** `aws s3 sync dir s3://bucket`, minus what restore.sh leaves out. */
async function syncUp(
  dir: string,
  objects: MemoryCheckpointObjectStore,
  exclude: ReadonlySet<string>,
) {
  for (const key of await filesUnder(dir)) {
    if (exclude.has(key)) continue;
    await objects.overwrite(
      key,
      new Uint8Array(await readFile(join(dir, key))),
    );
  }
}

/** A restored bucket whose version ids cannot coincide with the source's. */
async function restoredBucket() {
  const objects = createMemoryCheckpointObjectStore({ versioned: true });
  for (let i = 0; i < 50; i += 1) {
    await objects.overwrite(`filler/${i}`, new Uint8Array([i]));
  }
  return objects;
}

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "checkpoint-pins-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

function pointerOf(row: {
  manifestRef: string;
  manifestSha256: string;
  manifestVersion: string;
  revision?: number;
}): CheckpointPointer {
  return {
    committedAt: new Date(0),
    manifestRef: row.manifestRef,
    manifestSha256: row.manifestSha256,
    manifestVersion: row.manifestVersion,
    revision: row.revision ?? 0,
    turnId: null,
    versionsHeld: true,
  };
}

async function restorePlan(
  objects: MemoryCheckpointObjectStore,
  pointer: CheckpointPointer,
  seeded: Seeded,
  runtime = seeded.manifest.runtime,
  alternateProfileSha256s?: readonly string[],
  deletedOutputs: ReadonlySet<string> = new Set(),
) {
  const service = createCheckpointService({
    codecs,
    objectProtection: "locked",
    objects,
    store: {
      endedOutputs: async () =>
        new Map([...deletedOutputs].map((key) => [key, true])),
      listCheckpoints: async () => [],
      listPinnedCommits: async () => [],
      readPointer: async () => pointer,
    },
    workspaceBundles: createGitWorkspaceBundleVerifier(),
  });
  return service.getRestorePlan({
    runtime,
    ...(alternateProfileSha256s === undefined
      ? {}
      : { alternateProfileSha256s }),
    sessionId: seeded.row.sessionId,
  });
}

describe("backup → restore re-pin", () => {
  test("the restored checkpoint is ready under locked, on new versions, all held", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source, [{ path: "notes.txt", text: "n" }]);
      await syncDown(source, dir);
      const capture = await captureCheckpointObjects({
        codecs,
        objects: source,
        objectsDir: dir,
        rows: [seeded.row],
      });
      expect(capture.replaced).toEqual([]);

      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set([seeded.row.manifestRef]));
      const planned = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows: [seeded.row],
      });
      const [row] = await applyRepin({ objects: restored, planned });
      if (row === undefined) throw new Error("no row");
      expect(row.previousSha256).toBe(seeded.row.manifestSha256);
      expect(row.manifestSha256).not.toBe(seeded.row.manifestSha256);

      const bytes = await restored.get(
        seeded.row.manifestRef,
        row.manifestVersion,
      );
      if (bytes === undefined) throw new Error("manifest not written");
      expect(sha256Hex(bytes)).toBe(row.manifestSha256);
      const manifest = claudeCheckpointCodec.decode(bytes);
      const before = refsOf(seeded.manifest);
      const after = refsOf(manifest);
      // Same objects, same bytes, same part-list digests; only the ids moved.
      expect(after.map(({ version: _, ...ref }) => ref)).toEqual(
        before.map(({ version: _, ...ref }) => ref),
      );
      expect(manifest.transcripts.root.sha256).toBe(
        seeded.manifest.transcripts.root.sha256,
      );
      for (const [index, ref] of after.entries()) {
        expect(ref.version).toBeDefined();
        expect(ref.version).not.toBe(before[index]?.version);
        expect((await restored.head(ref.key, ref.version))?.held).toBe(true);
      }
      expect(
        (await restored.head(seeded.row.manifestRef, row.manifestVersion))
          ?.held,
      ).toBe(true);

      const result = await restorePlan(
        restored,
        pointerOf({ ...seeded.row, ...row }),
        seeded,
      );
      expect(result.status).toBe("ready");
      if (result.status !== "ready") return;
      expect(result.plan.manifestVersion).toBe(row.manifestVersion);
      expect(
        result.plan.artifacts.flatMap((artifact) => artifact.objects),
      ).toEqual(expect.arrayContaining(after));
    });
  });

  test("without the re-pin the backup's versions are not in the restored bucket", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source);
      await syncDown(source, dir);
      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set());
      const result = await restorePlan(
        restored,
        pointerOf({
          ...seeded.row,
          manifestVersion: seeded.row.manifestVersion ?? "",
        }),
        seeded,
      );
      expect(result.status).toBe("unavailable");
    });
  });

  test("backup keeps the pinned bytes of a key overwritten or delete-marked after commit", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source, [{ path: "a.txt", text: "pinned" }]);
      const overwritten = seeded.manifest.workspace.untracked[0]?.key ?? "";
      const deleted = seeded.manifest.transcripts.root.parts[0]?.key ?? "";
      await source.overwrite(overwritten, new TextEncoder().encode("tampered"));
      source.remove(deleted);
      await syncDown(source, dir);
      expect(await Bun.file(join(dir, deleted)).exists()).toBe(false);

      const { replaced } = await captureCheckpointObjects({
        codecs,
        objects: source,
        objectsDir: dir,
        rows: [seeded.row],
      });
      expect(replaced).toEqual([deleted, overwritten].sort());
      expect(await readFile(join(dir, overwritten), "utf8")).toBe("pinned");

      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set([seeded.row.manifestRef]));
      const planned = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows: [seeded.row],
      });
      expect(planned).toHaveLength(1);
    });
  });

  test("backup refuses a checkpoint whose pinned version is gone or does not hash", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source);
      const part = seeded.manifest.transcripts.root.parts[0];
      if (part?.version === undefined) throw new Error("no part");
      source.purgeVersion(part.key, part.version);
      await syncDown(source, dir);
      const refused = captureCheckpointObjects({
        codecs,
        objects: source,
        objectsDir: dir,
        rows: [
          seeded.row,
          { ...seeded.row, revision: 1, manifestSha256: "0".repeat(64) },
        ],
      });
      await expect(refused).rejects.toBeInstanceOf(CheckpointPinError);
      const error = (await refused.catch((e) => e)) as CheckpointPinError;
      expect(error.problems.join("\n")).toContain(
        `${part.key} (version ${part.version}) is missing`,
      );
      expect(error.problems.join("\n")).toContain("hashes to");
    });
  });

  test("a manifest key another checkpoint pins as an object is refused on both sides", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const victim = await seed(source);
      const victimBytes = await source.get(
        victim.row.manifestRef,
        victim.row.manifestVersion ?? undefined,
      );
      if (victimBytes === undefined) throw new Error("no manifest");
      // A second checkpoint whose untracked file is the first one's manifest.
      const borrower = await seed(source);
      const manifest: CheckpointManifest = {
        ...borrower.manifest,
        workspace: {
          ...borrower.manifest.workspace,
          untracked: [
            {
              bytes: victimBytes.byteLength,
              key: victim.row.manifestRef,
              path: "m.json",
              sha256: sha256Hex(victimBytes),
              version: victim.row.manifestVersion ?? "",
            },
          ],
        },
      };
      const sealed = claudeCheckpointCodec.encode(manifest);
      const ref = borrower.row.manifestRef.replace("manifest.json", "m2.json");
      const put = await source.putImmutable(ref, sealed.bytes);
      const row: CheckpointRow = {
        ...borrower.row,
        manifestRef: ref,
        manifestSha256: sealed.sha256,
        manifestVersion:
          put.outcome === "created" ? (put.version ?? null) : null,
      };
      await syncDown(source, dir);
      const rows = [victim.row, row];
      const capture = await captureCheckpointObjects({
        codecs,
        objects: source,
        objectsDir: dir,
        rows,
      }).catch((e) => e);
      expect(capture).toBeInstanceOf(CheckpointPinError);
      expect(String(capture.message)).toContain("which is the manifest of");

      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set(rows.map((r) => r.manifestRef)));
      const plan = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows,
      }).catch((e) => e);
      expect(plan).toBeInstanceOf(CheckpointPinError);
    });
  });

  test("restore refuses before writing when an object is missing, altered, or the manifest key exists", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source, [{ path: "u.txt", text: "u" }]);
      await syncDown(source, dir);
      const bundleKey = seeded.manifest.workspace.bundle.key;
      const untrackedKey = seeded.manifest.workspace.untracked[0]?.key ?? "";

      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set([seeded.row.manifestRef, bundleKey]));
      await restored.overwrite(untrackedKey, new TextEncoder().encode("x"));
      const before = restored.keys().length;
      const refused = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows: [seeded.row],
      }).catch((e) => e);
      expect(refused).toBeInstanceOf(CheckpointPinError);
      const problems = (refused as CheckpointPinError).problems.join("\n");
      expect(problems).toContain(`${bundleKey} is not in the bucket`);
      expect(problems).toContain(`${untrackedKey} (version`);
      expect(restored.keys().length).toBe(before);

      const occupied = await restoredBucket();
      await syncUp(dir, occupied, new Set());
      const taken = await planRepin({
        codecs,
        objects: occupied,
        objectsDir: dir,
        rows: [seeded.row],
      }).catch((e) => e);
      expect(String(taken.message)).toContain("already exists in the bucket");
    });
  });

  test("restore refuses a backup manifest that does not hash to its row", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source);
      await syncDown(source, dir);
      await writeFile(join(dir, seeded.row.manifestRef), "{}");
      const refused = await planRepin({
        codecs,
        objects: await restoredBucket(),
        objectsDir: dir,
        rows: [seeded.row],
      }).catch((e) => e);
      expect(String(refused.message)).toContain("hashes to");
    });
  });

  // upgrade's copy: a run that stopped after the re-pin wrote, or after it
  // committed, is run again from the same copy.
  test("a re-pin run again on the bucket it filled takes the manifest it wrote, before or after the rows were committed", async () => {
    await withDir(async (dir) => {
      const recorded = join(dir, "..", `${dir.split("/").pop()}-repinned`);
      try {
        const source = createMemoryCheckpointObjectStore({ versioned: true });
        const seeded = await seed(source, [{ path: "u.txt", text: "u" }]);
        await syncDown(source, dir);
        const restored = await restoredBucket();
        await syncUp(dir, restored, new Set([seeded.row.manifestRef]));
        const first = await planRepin({
          codecs,
          objects: restored,
          objectsDir: dir,
          recorded,
          rows: [seeded.row],
        });
        await recordRepinned(recorded, first);
        const [written] = await applyRepin({
          objects: restored,
          planned: first,
        });
        if (written === undefined) throw new Error("no row");
        const keys = restored.keys().length;

        // Stopped before the commit: the row still names the copy's manifest.
        const uncommitted = await planRepin({
          codecs,
          objects: restored,
          objectsDir: dir,
          recorded,
          rows: [seeded.row],
        });
        expect(
          uncommitted.map((p) => [p.manifestSha256, p.writtenVersion]),
        ).toEqual([[written.manifestSha256, written.manifestVersion]]);
        const [again] = await applyRepin({
          objects: restored,
          planned: uncommitted,
        });
        expect(again?.manifestVersion).toBe(written.manifestVersion);
        expect(restored.keys().length).toBe(keys);

        // Stopped after it: the row names what the first run recorded.
        const committed = {
          ...seeded.row,
          manifestSha256: written.manifestSha256,
          manifestVersion: written.manifestVersion,
        };
        const rerun = await planRepin({
          codecs,
          objects: restored,
          objectsDir: dir,
          recorded,
          rows: [committed],
        });
        expect(rerun.map((p) => [p.manifestSha256, p.writtenVersion])).toEqual([
          [written.manifestSha256, written.manifestVersion],
        ]);
        const [same] = await applyRepin({ objects: restored, planned: rerun });
        expect(same?.previousSha256).toBe(written.manifestSha256);
        expect(restored.keys().length).toBe(keys);
        const result = await restorePlan(
          restored,
          pointerOf({ ...committed, ...same }),
          seeded,
        );
        expect(result.status).toBe("ready");

        const unrecorded = await planRepin({
          codecs,
          objects: restored,
          objectsDir: dir,
          rows: [committed],
        }).catch((e) => e);
        expect(String(unrecorded.message)).toContain("hashes to");
      } finally {
        await rm(recorded, { force: true, recursive: true });
      }
    });
  });

  test("a committed re-pin whose bucket was then lost is planned again from the recorded manifest", async () => {
    await withDir(async (dir) => {
      const recorded = join(dir, "..", `${dir.split("/").pop()}-repinned`);
      try {
        const source = createMemoryCheckpointObjectStore({ versioned: true });
        const seeded = await seed(source, [{ path: "u.txt", text: "u" }]);
        await syncDown(source, dir);
        const lost = await restoredBucket();
        await syncUp(dir, lost, new Set([seeded.row.manifestRef]));
        const first = await planRepin({
          codecs,
          objects: lost,
          objectsDir: dir,
          recorded,
          rows: [seeded.row],
        });
        await recordRepinned(recorded, first);
        const [written] = await applyRepin({ objects: lost, planned: first });
        if (written === undefined) throw new Error("no row");
        const committed = {
          ...seeded.row,
          manifestSha256: written.manifestSha256,
          manifestVersion: written.manifestVersion,
        };

        // A new LocalStack: the same bytes come back under other version ids.
        const fresh = await restoredBucket();
        await fresh.overwrite("filler/new", new Uint8Array([1]));
        await syncUp(dir, fresh, new Set([seeded.row.manifestRef]));
        const refused = await planRepin({
          codecs,
          objects: fresh,
          objectsDir: dir,
          rows: [committed],
        }).catch((e) => e);
        expect(String(refused.message)).toContain("hashes to");

        const planned = await planRepin({
          codecs,
          objects: fresh,
          objectsDir: dir,
          recorded,
          rows: [committed],
        });
        const [row] = await applyRepin({ objects: fresh, planned });
        if (row === undefined) throw new Error("no row");
        expect(row.previousSha256).toBe(written.manifestSha256);
        expect(row.manifestSha256).not.toBe(written.manifestSha256);
        const result = await restorePlan(
          fresh,
          pointerOf({ ...committed, ...row }),
          seeded,
        );
        expect(result.status).toBe("ready");
      } finally {
        await rm(recorded, { force: true, recursive: true });
      }
    });
  });

  test("every revision of a session is re-pinned, and parts they share get one version", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const first = await seed(source);
      // Revision 1 of the same session: the transcript parts carry over, the
      // bundle is the new attempt's own.
      const attempt = `attempt-${randomUUID().slice(0, 8)}`;
      const manifestRef = manifestRefFor(
        first.row.sessionId,
        1,
        attempt,
        publishId(),
      );
      const bundle = await createGitBundle({ message: "revision 1" });
      const bundleKey = manifestRef.replace(
        "manifest.json",
        "workspace.bundle",
      );
      const bundlePut = await source.putImmutable(bundleKey, bundle.bytes);
      const manifest: CheckpointManifest = {
        ...first.manifest,
        revision: 1,
        workspace: {
          ...first.manifest.workspace,
          bundle: {
            bytes: bundle.bytes.byteLength,
            key: bundleKey,
            sha256: bundle.sha256,
            ...(bundlePut.outcome === "created"
              ? { version: bundlePut.version }
              : {}),
          },
          gitCommit: bundle.commit,
        },
      };
      const sealed = claudeCheckpointCodec.encode(manifest);
      const put = await source.putImmutable(manifestRef, sealed.bytes);
      const second: CheckpointRow = {
        manifestRef,
        manifestSha256: sealed.sha256,
        manifestVersion:
          put.outcome === "created" ? (put.version ?? null) : null,
        revision: 1,
        sessionId: first.row.sessionId,
      };
      const rows = [first.row, second];
      await syncDown(source, dir);
      await captureCheckpointObjects({
        codecs,
        objects: source,
        objectsDir: dir,
        rows,
      });

      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set(rows.map((row) => row.manifestRef)));
      const planned = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows,
      });
      const repinned = await applyRepin({ objects: restored, planned });
      expect(repinned.map((row) => row.revision)).toEqual([0, 1]);
      const [older, newer] = planned;
      if (older === undefined || newer === undefined) throw new Error("rows");
      expect(newer.manifest.transcripts.root.parts).toEqual(
        older.manifest.transcripts.root.parts,
      );
      for (const [index, checkpoint] of planned.entries()) {
        const row = repinned[index];
        if (row === undefined) throw new Error("row");
        const bytes = await restored.get(
          checkpoint.row.manifestRef,
          row.manifestVersion,
        );
        expect(bytes && sha256Hex(bytes)).toBe(row.manifestSha256);
        for (const ref of refsOf(checkpoint.manifest)) {
          expect((await restored.head(ref.key, ref.version))?.held).toBe(true);
        }
      }
    });
  });

  test("a checkpoint's stored outputs are captured, re-pinned and held; an omitted one is skipped", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source, [], undefined, undefined, [
        { path: "out/report.md", text: "# report" },
      ]);
      const stored = (seeded.manifest.outputs ?? []).find(
        (output) => !("omitted" in output),
      );
      if (stored === undefined || "omitted" in stored) {
        throw new Error("no stored output");
      }
      expect(refsOf(seeded.manifest).map((ref) => ref.key)).toContain(
        stored.key,
      );

      await source.overwrite(stored.key, new TextEncoder().encode("tampered"));
      await syncDown(source, dir);
      const { replaced } = await captureCheckpointObjects({
        codecs,
        objects: source,
        objectsDir: dir,
        rows: [seeded.row],
      });
      expect(replaced).toContain(stored.key);
      expect(await readFile(join(dir, stored.key), "utf8")).toBe("# report");
      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set([seeded.row.manifestRef]));
      const planned = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows: [seeded.row],
      });
      const [row] = await applyRepin({ objects: restored, planned });
      if (row === undefined) throw new Error("no row");
      const bytes = await restored.get(
        seeded.row.manifestRef,
        row.manifestVersion,
      );
      if (bytes === undefined) throw new Error("manifest not written");
      const written = claudeCheckpointCodec.decode(bytes);

      const repinned = (written.outputs ?? []).find(
        (output) => !("omitted" in output),
      );
      if (repinned === undefined || "omitted" in repinned) {
        throw new Error("no repinned output");
      }
      expect(repinned.version).toBeDefined();
      expect(repinned.version).not.toBe(stored.version);
      expect(repinned.version).toBe((await restored.head(stored.key))?.version);
      expect((await restored.head(repinned.key, repinned.version))?.held).toBe(
        true,
      );
      expect(written.outputs?.at(-1)).toEqual({
        bytes: 1 << 30,
        omitted: "too_large",
        path: "out/huge.bin",
      });

      const result = await restorePlan(
        restored,
        pointerOf({ ...seeded.row, ...row }),
        seeded,
      );
      expect(result.status).toBe("ready");
    });
  });

  test("an output deleted for its age is neither captured, re-pinned nor checked, and the checkpoint is whole without it", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source, [], undefined, undefined, [
        { path: "out/old.md", text: "# old" },
        { path: "out/new.md", text: "# new" },
      ]);
      const [old, kept] = storedOutputs(seeded.manifest.outputs);
      if (old?.version === undefined || kept === undefined) {
        throw new Error("no stored outputs");
      }
      source.purgeVersion(old.key, old.version);
      const deletedOutputs = new Set([old.key]);
      const backup = {
        codecs,
        objects: source,
        objectsDir: dir,
        rows: [seeded.row],
      };
      await syncDown(source, dir);
      // Not known to be deleted, it is said to be missing.
      expect((await captureCheckpointObjects(backup)).lostOutputs).toEqual([
        old.key,
      ]);
      expect(
        (await captureCheckpointObjects({ ...backup, deletedOutputs }))
          .lostOutputs,
      ).toEqual([]);

      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set([seeded.row.manifestRef]));
      const restore = { ...backup, objects: restored };
      const planned = await planRepin({ ...restore, deletedOutputs });
      const [row] = await applyRepin({
        deletedOutputs,
        objects: restored,
        planned,
      });
      const bytes = await restored.get(
        seeded.row.manifestRef,
        row?.manifestVersion,
      );
      if (row === undefined || bytes === undefined) throw new Error("no row");
      const manifest = claudeCheckpointCodec.decode(bytes);
      // Its name and size are still listed.
      expect(storedOutputs(manifest.outputs)[0]).toEqual(old);
      expect(refsOf(manifest, deletedOutputs).map(({ key }) => key)).toContain(
        kept.key,
      );

      const verified = {
        objects: restored,
        read: ReadObjects.none(),
        rows: parseRows(
          `${row.sessionId}|${row.revision}|${seeded.row.manifestRef}|${row.manifestSha256}|${row.manifestVersion}|t|1`,
        ),
      };
      expect((await verifyRows(verified)).lines).toEqual([
        expect.stringMatching(/^PASS /),
        expect.stringContaining(old.key),
      ]);
      expect((await verifyRows({ ...verified, deletedOutputs })).lines).toEqual(
        [expect.stringMatching(/^PASS /)],
      );

      const result = await restorePlan(
        restored,
        pointerOf({ ...seeded.row, ...row }),
        seeded,
        undefined,
        undefined,
        deletedOutputs,
      );
      if (result.status !== "ready") throw new Error(result.status);
      expect(
        await planProblems(
          restored,
          pinnedObjectsOf(result.plan, manifest, bytes, deletedOutputs),
        ),
      ).toEqual([]);
    });
    expect(await verifyRestoreVariable("DELETED_OUTPUTS")).toBe(
      DELETED_OUTPUTS_SQL,
    );
  });

  test("a backup without an output the store had lost is restored whole, one that carried it and lost it on the way is refused", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source, [], undefined, undefined, [
        { path: "out/report.md", text: "# report" },
      ]);
      const [report] = storedOutputs(seeded.manifest.outputs);
      if (report?.version === undefined) throw new Error("no stored output");
      const rows = [seeded.row];
      const backup = { codecs, objectsDir: dir, rows };
      await syncDown(source, dir);
      const leftBehind = await restoredBucket();
      const manifests = new Set([seeded.row.manifestRef]);
      await syncUp(dir, leftBehind, new Set([...manifests, report.key]));
      await expect(
        planRepin({ ...backup, objects: leftBehind }),
      ).rejects.toThrow(report.key);

      await rm(join(dir, report.key));
      source.purgeVersion(report.key, report.version);
      await captureCheckpointObjects({ ...backup, objects: source });
      const restored = await restoredBucket();
      await syncUp(dir, restored, manifests);
      const planned = await planRepin({ ...backup, objects: restored });
      expect(planned.map(({ lostOutputs }) => [...lostOutputs])).toEqual([
        [report.key],
      ]);
      const [row] = await applyRepin({ objects: restored, planned });
      if (row === undefined) throw new Error("no row");
      const bytes = await restored.get(
        seeded.row.manifestRef,
        row.manifestVersion,
      );
      if (bytes === undefined) throw new Error("no manifest");
      const result = await restorePlan(
        restored,
        pointerOf({ ...seeded.row, ...row }),
        seeded,
      );
      if (result.status !== "ready") throw new Error(result.status);
      expect(result.plan.fallback).toBeUndefined();
      expect(
        await planProblems(
          restored,
          pinnedObjectsOf(
            result.plan,
            claudeCheckpointCodec.decode(bytes),
            bytes,
          ),
        ),
      ).toEqual([]);
    });
  });

  test("a backup counts the outputs marked deleted since a minute before its dump", async () => {
    const script = await readFile(
      join(import.meta.dir, "../scripts/backup.sh"),
      "utf8",
    );
    const query =
      /"(SELECT count\(DISTINCT [^"]+ FROM checkpoint_output_expiries [^"]+)"/
        .exec(script)?.[1]
        ?.replace("$DUMP_AT", "2026-01-01 00:00:00+00");
    if (query === undefined) throw new Error("backup.sh has no such query");
    const client = await migratedPGlite();
    try {
      const id = randomUUID();
      await closedSession(client, id, 0);
      const ended = (key: string, path: string, deletedAt: string | null) =>
        client.query(
          `INSERT INTO checkpoint_output_expiries (session_id, object_key, path_sha256, expires_at, deleted_at)
           VALUES ($1, $2, $3, '2025-12-01', $4)`,
          [id, key, path, deletedAt],
        );
      await ended("waiting", "a", null);
      await ended("before", "a", "2025-12-31 23:58:59+00");
      expect((await client.query(query)).rows).toEqual([{ count: 0 }]);
      await ended("just-before", "a", "2025-12-31 23:59:01+00");
      await ended("during", "a", "2026-01-01 00:00:05+00");
      await ended("during", "b", "2026-01-01 00:00:05+00");
      expect((await client.query(query)).rows).toEqual([{ count: 2 }]);
    } finally {
      await client.close();
    }
  });

  test("verify-restore's plan check reads back and holds a stored output like a transcript part", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const seeded = await seed(source, [], undefined, undefined, [
        { path: "out/report.md", text: "# report" },
      ]);
      await syncDown(source, dir);
      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set([seeded.row.manifestRef]));
      const planned = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows: [seeded.row],
      });
      const [row] = await applyRepin({ objects: restored, planned });
      if (row === undefined) throw new Error("no row");
      const bytes = await restored.get(
        seeded.row.manifestRef,
        row.manifestVersion,
      );
      if (bytes === undefined) throw new Error("manifest not written");
      const manifest = claudeCheckpointCodec.decode(bytes);
      const result = await restorePlan(
        restored,
        pointerOf({ ...seeded.row, ...row }),
        seeded,
      );
      if (result.status !== "ready") throw new Error(result.status);
      const stored = storedOutputs(manifest.outputs)[0];
      if (stored?.version === undefined) throw new Error("no stored output");

      // The plan's artifacts do not list outputs; the manifest does.
      expect(
        result.plan.artifacts.flatMap((a) => a.objects).map((o) => o.key),
      ).not.toContain(stored.key);
      const pinned = pinnedObjectsOf(result.plan, manifest, bytes);
      expect(pinned.map((o) => o.key)).toContain(stored.key);
      expect(await planProblems(restored, pinned)).toEqual([]);

      restored.releaseHold(stored.key, stored.version);
      expect(await planProblems(restored, pinned)).toEqual([
        `${stored.key} version ${stored.version} is not held`,
      ]);

      // Gone, it is no fault of the plan: nothing restores from it.
      restored.purgeVersion(stored.key, stored.version);
      expect(await planProblems(restored, pinned)).toEqual([]);
    });
  });

  describe("the check of a checkpoint row", () => {
    /**
     * A held checkpoint with a stored output, judged as its row states it.
     * `sealed` puts another manifest in its place, `spoil` changes the
     * bucket after everything is held.
     */
    async function judged(
      change: {
        row?: Partial<Pick<CheckpointRow, "revision" | "sessionId">>;
        sealed?: (manifest: CheckpointManifest) => Uint8Array;
        spoil?: (
          store: MemoryCheckpointObjectStore,
          manifest: CheckpointManifest,
        ) => void;
      } = {},
    ) {
      const store = createMemoryCheckpointObjectStore({ versioned: true });
      const { manifest, row: seeded } = await seed(
        store,
        [{ path: "notes.txt", text: "n" }],
        undefined,
        undefined,
        [{ path: "out/report.md", text: "# report" }],
      );
      const pinned = refsOf(manifest) as (ObjectRef & { version: string })[];
      const bytes = change.sealed?.(manifest);
      let row = seeded;
      if (bytes !== undefined) {
        const manifestRef = `${row.manifestRef}.other`;
        await store.putImmutable(manifestRef, bytes);
        row = {
          ...row,
          manifestRef,
          manifestSha256: sha256Hex(bytes),
          manifestVersion: (await store.head(manifestRef))?.version ?? null,
        };
      }
      await store.hold?.(row.manifestRef, row.manifestVersion as string);
      for (const { key, version } of pinned) await store.hold?.(key, version);
      change.spoil?.(store, manifest);

      const listed = new Map(
        (await store.listVersions("")).map(({ key, version }) => [
          JSON.stringify([key, version]),
          "listed",
        ]),
      );
      const { revision, sessionId } = { ...row, ...change.row };
      let result = { lines: [] as string[], plan: [] as string[] };
      await withDir(async (dir) => {
        const file = join(dir, "read");
        await writeFile(file, "");
        const read = await ReadObjects.open(file, async () => listed);
        const { lines } = await verifyRows({
          objects: store,
          read,
          rows: parseRows(
            `${sessionId}|${revision}|${row.manifestRef}|${row.manifestSha256}|${row.manifestVersion}|t|1`,
          ),
        });
        // The plan step of verify-restore.sh is handed the same read file,
        // and asks nothing of an object the rows step noted as read.
        const outputs = new Set<ObjectRef>(storedOutputs(manifest.outputs));
        const planned = pinned.map((ref) =>
          outputs.has(ref) ? { ...ref, output: true as const } : ref,
        );
        result = { lines, plan: await planProblems(store, planned, read) };
      });
      return { ...result, manifest };
    }

    const noteOf = (manifest: CheckpointManifest) => {
      const [note] = manifest.workspace.untracked;
      if (note?.version === undefined) throw new Error("no untracked file");
      return { ...note, version: note.version };
    };
    const outputOf = (manifest: CheckpointManifest) => {
      const [output] = storedOutputs(manifest.outputs);
      if (output?.version === undefined) throw new Error("no stored output");
      return { ...output, version: output.version };
    };
    /** The manifest again, its untracked file stated as `note`. */
    const stating = (
      manifest: CheckpointManifest,
      note: CheckpointManifest["workspace"]["untracked"][number],
    ) =>
      claudeCheckpointCodec.encode({
        ...manifest,
        workspace: { ...manifest.workspace, untracked: [note] },
      }).bytes;

    test("passes one that is whole, and its plan", async () => {
      const { lines, plan } = await judged();
      expect(lines).toEqual([expect.stringMatching(/^PASS /)]);
      expect(plan).toEqual([]);
    });

    test("fails on an object not held, and the plan step after it does too", async () => {
      const { lines, manifest, plan } = await judged({
        spoil: (store, manifest) => {
          const { key, version } = noteOf(manifest);
          store.releaseHold(key, version);
        },
      });
      const { key, version } = noteOf(manifest);
      expect({ lines, plan }).toEqual({
        lines: [
          expect.stringMatching(/^FAIL .* part: .* has legal hold 'OFF'/),
        ],
        plan: [`${key} version ${version} is not held`],
      });
    });

    test("fails on an object the manifest names without a version", async () => {
      const { lines } = await judged({
        sealed: (manifest) => {
          const { version: _, ...unpinned } = noteOf(manifest);
          return stating(manifest, unpinned);
        },
      });
      expect(lines).toEqual([
        expect.stringMatching(/^FAIL .* part: .* is not pinned by version/),
      ]);
    });

    test("fails on an object of another size than the manifest says", async () => {
      const { lines } = await judged({
        sealed: (manifest) => {
          const note = noteOf(manifest);
          return stating(manifest, { ...note, bytes: note.bytes + 1 });
        },
      });
      expect(lines).toEqual([
        expect.stringMatching(/^FAIL .* part: 1 bytes, manifest says 2 /),
      ]);
    });

    test("notes a stored output that is gone, and passes, its plan too", async () => {
      const { lines, manifest, plan } = await judged({
        spoil: (store, manifest) => {
          const { key, version } = outputOf(manifest);
          store.releaseHold(key, version);
          store.purgeVersion(key, version);
        },
      });
      expect(lines).toEqual([
        expect.stringMatching(/^PASS /),
        expect.stringMatching(
          new RegExp(`^NOTE .*output ${outputOf(manifest).key} is not in`),
        ),
      ]);
      expect(plan).toEqual([]);
    });

    test("fails on a stored output that is there but not as the manifest says", async () => {
      for (const [stated, problem] of [
        [{ bytes: 1_000 }, /^FAIL .* part: \d+ bytes, manifest says 1000 /],
        [{ sha256: "0".repeat(64) }, /^FAIL .* part: sha256 .* != /],
      ] as const) {
        const { lines } = await judged({
          sealed: (manifest) => {
            const { key } = outputOf(manifest);
            return claudeCheckpointCodec.encode({
              ...manifest,
              outputs: (manifest.outputs ?? []).map((output) =>
                "key" in output && output.key === key
                  ? { ...output, ...stated }
                  : output,
              ),
            }).bytes;
          },
        });
        expect(lines).toEqual([expect.stringMatching(problem)]);
      }
    });

    test("fails on a file of the workspace that is gone", async () => {
      const { lines, manifest, plan } = await judged({
        spoil: (store, manifest) => {
          const { key, version } = noteOf(manifest);
          store.releaseHold(key, version);
          store.purgeVersion(key, version);
        },
      });
      const { key } = noteOf(manifest);
      expect(lines).toEqual([expect.stringContaining(`FAIL`)]);
      expect(lines[0]).toContain(`object missing ${key}`);
      expect(plan).toHaveLength(1);
    });

    test("fails on the manifest of another session or another revision", async () => {
      for (const row of [{ sessionId: randomUUID() }, { revision: 1 }]) {
        const { lines, manifest } = await judged({ row });
        expect(lines).toEqual([
          expect.stringContaining(
            `manifest: sealed for ${manifest.sessionId}@0, not this row`,
          ),
        ]);
      }
    });

    test("fails on a manifest that does not decode", async () => {
      const { lines } = await judged({
        sealed: () => new TextEncoder().encode("{}"),
      });
      expect(lines).toEqual([
        expect.stringMatching(/^FAIL .* manifest: codec rejected it: /),
      ]);
    });
  });

  describe("a second check of the same bucket", () => {
    /** A held checkpoint, and its bucket checked as each `upgrade` run does. */
    async function checked(file: string) {
      const store = createMemoryCheckpointObjectStore({ versioned: true });
      const replaced = new Map<string, Uint8Array>();
      const objects: MemoryCheckpointObjectStore = {
        ...store,
        stream: async (key, version) => {
          const other = replaced.get(key);
          if (other === undefined) return store.stream(key, version);
          return (async function* () {
            yield other;
          })();
        },
      };
      const rows: string[] = [];
      const commit = async () => {
        const { manifest, row } = await seed(store, [
          { path: "notes.txt", text: "n" },
        ]);
        const refs = refsOf(manifest) as (ObjectRef & { version: string })[];
        await store.hold?.(row.manifestRef, row.manifestVersion as string);
        for (const { key, version } of refs) await store.hold?.(key, version);
        rows.push(
          `${row.sessionId}|${row.revision}|${row.manifestRef}|${row.manifestSha256}|${row.manifestVersion}|t|1`,
        );
        return {
          keys: [row.manifestRef, ...refs.map(({ key }) => key)].sort(),
          part: refs[0] as (typeof refs)[number],
        };
      };
      // Two versions a page, so the listing is followed to its end.
      const client = {
        send: async (command: object) => {
          const { input } = command as { input: { KeyMarker?: string } };
          const all = await store.listVersions("");
          const from = Number(input.KeyMarker ?? 0);
          return {
            IsTruncated: from + 2 < all.length,
            NextKeyMarker: String(from + 2),
            Versions: all.slice(from, from + 2).map(({ key, version }) => ({
              ETag: sha256Hex(replaced.get(key) ?? new Uint8Array()),
              Key: key,
              LastModified: new Date(0),
              Size: 1,
              VersionId: version,
            })),
          };
        },
      };
      const check = async (
        list = () => listVersions(client as never, "bucket"),
      ) => {
        store.resetReads();
        const read = await ReadObjects.open(file, list);
        const { lines } = await verifyRows({
          objects,
          read,
          rows: parseRows(rows.join("\n")),
        });
        await read.save(file);
        return { lines, read, reads: [...new Set(store.reads())].sort() };
      };
      await writeFile(file, "");
      const first = await commit();
      const { lines, reads } = await check();
      expect(lines).toEqual([expect.stringMatching(/^PASS /)]);
      expect(reads).toEqual(first.keys);
      return { check, commit, first, objects, replaced, rows, store };
    }

    test("reads a checkpoint committed since, and none it read before", async () => {
      await withDir(async (dir) => {
        const { check, commit } = await checked(join(dir, "read"));
        expect((await check()).reads).toEqual([]);
        const added = await commit();
        const { lines, reads } = await check();
        expect(lines.map((line) => line.slice(0, 4))).toEqual(["PASS", "PASS"]);
        expect(reads).toEqual(added.keys);
      });
    });

    test("fails on an object deleted or replaced since", async () => {
      await withDir(async (dir) => {
        const {
          check,
          first: { part },
          objects,
          replaced,
          store,
        } = await checked(join(dir, "read"));
        replaced.set(part.key, new TextEncoder().encode("other"));
        const { lines, read } = await check();
        expect(lines).toEqual([
          expect.stringMatching(/^FAIL .* part: sha256 .* != /),
        ]);
        expect(await planProblems(objects, [part], read)).toEqual([
          `${part.key} version ${part.version} does not read back`,
        ]);

        replaced.clear();
        await store.purge(part);
        expect((await check()).lines).toEqual([
          expect.stringContaining(`object missing ${part.key}`),
        ]);
      });
    });

    test("asks again of an object stated otherwise or not held, and of a row no longer held", async () => {
      await withDir(async (dir) => {
        const {
          check,
          first: { part },
          objects,
          rows,
        } = await checked(join(dir, "read"));
        const { read } = await check();
        const { key, version } = part;
        expect(await planProblems(objects, [part], read)).toEqual([]);
        for (const other of [
          { ...part, sha256: "0".repeat(64) },
          { ...part, bytes: part.bytes + 1 },
        ]) {
          expect(await planProblems(objects, [other], read)).toEqual([
            `${key} version ${version} does not read back`,
          ]);
        }

        const empty = join(dir, "empty");
        await writeFile(empty, "");
        const listing = new Map([[JSON.stringify([key, version]), "listed"]]);
        const fresh = await ReadObjects.open(empty, async () => listing);
        const released = {
          ...objects,
          head: async () => ({ bytes: part.bytes, held: false }),
        };
        for (const _ of ["first", "second"]) {
          expect(await planProblems(released, [part], fresh)).toEqual([
            `${key} version ${version} is not held`,
          ]);
        }

        rows[0] = rows[0]?.replace("|t|1", "|f|1") as string;
        expect((await check()).lines).toEqual([
          expect.stringContaining("versions_held is false"),
        ]);
      });
    });

    test("reads everything when the bucket cannot be listed", async () => {
      await withDir(async (dir) => {
        const { check, first } = await checked(join(dir, "read"));
        const said = spyOn(console, "error").mockImplementation(() => {});
        try {
          const { lines, reads } = await check(async () => {
            throw new Error("AccessDenied");
          });
          expect(lines).toEqual([expect.stringMatching(/^PASS /)]);
          expect(reads).toEqual(first.keys);
          expect(said.mock.calls.flat()).toEqual([
            "verify: the bucket's versions could not be listed (AccessDenied); reading every object",
            "verify: 1 of 1 checkpoints",
          ]);
        } finally {
          said.mockRestore();
        }
      });
    });
  });

  test("an incremental checkpoint's base bundles are captured, re-pinned and held", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const chain = await createGitBundleChain();
      const first = await seed(source, [], chain.base);
      const base = first.manifest.workspace.bundle;
      // Revision 1 uploads only the tip and names revision 0's bundle, where
      // revision 0 wrote it, as its base.
      const manifestRef = manifestRefFor(
        first.row.sessionId,
        1,
        `attempt-${randomUUID().slice(0, 8)}`,
        publishId(),
      );
      const tipKey = manifestRef.replace("manifest.json", "workspace.bundle");
      const tipPut = await source.putImmutable(tipKey, chain.tip.bytes);
      const incremental: CheckpointManifest = {
        ...first.manifest,
        revision: 1,
        workspace: {
          ...first.manifest.workspace,
          baseBundles: [base],
          bundle: {
            bytes: chain.tip.bytes.byteLength,
            key: tipKey,
            sha256: chain.tip.sha256,
            ...(tipPut.outcome === "created"
              ? { version: tipPut.version }
              : {}),
          },
          gitCommit: chain.tip.commit,
        },
      };
      const sealed = claudeCheckpointCodec.encode(incremental);
      const put = await source.putImmutable(manifestRef, sealed.bytes);
      const second: CheckpointRow = {
        manifestRef,
        manifestSha256: sealed.sha256,
        manifestVersion:
          put.outcome === "created" ? (put.version ?? null) : null,
        revision: 1,
        sessionId: first.row.sessionId,
      };
      expect(refsOf(incremental).map((ref) => ref.key)).toContain(base.key);

      // Only revision 1 is backed up, as after revision 0 was collected: its
      // base must come from its own manifest. The sync saw the key already
      // overwritten, so only a capture by version keeps the base's bytes.
      await source.overwrite(base.key, new TextEncoder().encode("overwritten"));
      await syncDown(source, dir);
      const { replaced } = await captureCheckpointObjects({
        codecs,
        objects: source,
        objectsDir: dir,
        rows: [second],
      });
      expect(replaced).toEqual([base.key]);

      const restored = await restoredBucket();
      await syncUp(
        dir,
        restored,
        new Set([first.row.manifestRef, manifestRef]),
      );
      const planned = await planRepin({
        codecs,
        objects: restored,
        objectsDir: dir,
        rows: [second],
      });
      const [row] = await applyRepin({ objects: restored, planned });
      if (row === undefined) throw new Error("no row");
      const bytes = await restored.get(manifestRef, row.manifestVersion);
      if (bytes === undefined) throw new Error("manifest not written");
      const written = claudeCheckpointCodec.decode(bytes);
      const [repinnedBase, ...rest] = written.workspace.baseBundles ?? [];
      expect(rest).toEqual([]);
      expect(repinnedBase?.version).toBeDefined();
      expect(repinnedBase?.version).not.toBe(base.version);
      expect(repinnedBase?.version).toBe(
        (await restored.head(base.key))?.version,
      );
      for (const ref of refsOf(written)) {
        expect((await restored.head(ref.key, ref.version))?.held).toBe(true);
      }

      const result = await restorePlan(
        restored,
        pointerOf({ ...second, ...row, revision: 1 }),
        { manifest: incremental, row: second },
      );
      expect(result.status).toBe("ready");
    });
  });
});

describe("archived session events through backup → restore", () => {
  async function archived(objects: MemoryCheckpointObjectStore, text: string) {
    const bytes = new TextEncoder().encode(text);
    const objectKey = `session-archive/${randomUUID()}/events-1-2-${publishId().slice(0, 16)}.jsonl.gz`;
    const put = await objects.putImmutable(objectKey, bytes);
    if (put.outcome === "conflict" || put.version === undefined) {
      throw new Error("no version");
    }
    await objects.hold?.(objectKey, put.version);
    return {
      table: "session_event_archives",
      bytes: bytes.byteLength,
      objectKey,
      sessionId: randomUUID(),
      sha256: sha256Hex(bytes),
      versionId: put.version,
      day: "2026-01-02",
      count: 2,
    } satisfies ArchiveRow;
  }

  test("a chunk is captured at its version and re-pinned, held, on the restored bucket", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const row = await archived(source, '{"id":1}\n{"id":2}\n');
      // A later object under the key must not stand in for the pinned one.
      await source.overwrite(row.objectKey, new TextEncoder().encode("other"));
      await syncDown(source, dir);
      const capture = await captureArchiveObjects({
        objects: source,
        objectsDir: dir,
        rows: [row],
      });
      expect(capture.replaced).toEqual([row.objectKey]);

      const restored = await restoredBucket();
      await syncUp(dir, restored, new Set());
      const planned = await planArchiveRepin({
        objects: restored,
        rows: [row],
      });
      expect(planned).toHaveLength(1);
      const [plan] = planned;
      if (plan === undefined) throw new Error("no plan");
      expect(plan.version).not.toBe(row.versionId);
      expect((await restored.head(row.objectKey, plan.version))?.held).not.toBe(
        true,
      );
      await applyArchiveRepin({ objects: restored, planned });
      expect((await restored.head(row.objectKey, plan.version))?.held).toBe(
        true,
      );
      const bytes = await restored.get(row.objectKey, plan.version);
      if (bytes === undefined) throw new Error("not restored");
      expect(sha256Hex(bytes)).toBe(row.sha256);
    });
  });

  test("a chunk missing or altered is refused on both sides before anything is held", async () => {
    await withDir(async (dir) => {
      const source = createMemoryCheckpointObjectStore({ versioned: true });
      const row = await archived(source, '{"id":1}\n');
      await expect(
        captureArchiveObjects({
          objects: source,
          objectsDir: dir,
          rows: [{ ...row, sha256: "0".repeat(64) }],
        }),
      ).rejects.toBeInstanceOf(CheckpointPinError);

      const restored = await restoredBucket();
      await expect(
        planArchiveRepin({ objects: restored, rows: [row] }),
      ).rejects.toBeInstanceOf(CheckpointPinError);
      await restored.overwrite(row.objectKey, new TextEncoder().encode("x"));
      await expect(
        planArchiveRepin({ objects: restored, rows: [row] }),
      ).rejects.toThrow("does not match the row");
    });
  });
});

describe("plans against a target worker image (verify-restore.sh --image)", () => {
  const REPOSITORY_ID = "sample-app";
  const REPOSITORY = {
    url: "https://github.com/acme/sample-app.git",
    branch: "main",
    auth: { kind: "github_app" as const, registered: true as const },
  };
  const catalog = async () =>
    testCatalog({ repositories: { [REPOSITORY_ID]: REPOSITORY } });
  const spec = testSpecSource();
  const sessionOf = async (
    overrides: Partial<Parameters<typeof sessionClaim>[0]> = {},
  ) => ({
    branch: REPOSITORY.branch,
    model: spec.model,
    ownerId: "owner-a",
    spec,
    legacyConfigs: [] as RuntimeConfig[],
    githubAttached: false,
    repoUrl: REPOSITORY.url,
    repositoryId: REPOSITORY_ID,
    repositoryMode: "repository" as const,
    platformPrompt: null,
    ...overrides,
  });
  // What an image's worker would stamp: the output of image-runtime.ts.
  const imageOf = (
    claims: Record<string, unknown>,
    fingerprint?: Parameters<typeof imageRuntimeOf>[1],
  ) => parseImageRuntime(JSON.stringify(imageRuntimeOf(claims, fingerprint)));

  test("the claim is the session's owner and its pinned spec; a session the catalog no longer runs is refused", async () => {
    const resolved = await catalog();
    const claim = sessionClaim(await sessionOf({}), resolved);
    expect(claim.principal).toEqual({ owner_scope: "owner-a" });
    expect(claim.runtime_config).toMatchObject({
      model: spec.model,
      tools: spec.tools,
      permission_mode: spec.permission_mode,
      provider: {
        kind: spec.connection.kind,
        endpoint: spec.connection.endpoint,
      },
    });
    expect(claim).not.toHaveProperty("workspace");
    for (const [overrides, message] of [
      [{ spec: null }, "holds no spec pin"],
      [
        { spec: { ...spec, connection: { ...spec.connection, id: "gone" } } },
        "connection gone of the session's spec is not in the catalog",
      ],
      [
        { spec: { ...spec, model: "claude-retired" } },
        "no longer offers model claude-retired",
      ],
      [{ repoUrl: "https://moved.invalid/app.git" }, "is not in the catalog"],
    ] as const) {
      const session = await sessionOf(
        overrides as Partial<Parameters<typeof sessionClaim>[0]>,
      );
      expect(() => sessionClaim(session, resolved)).toThrow(message);
    }
  });

  test("a session without a repository is asked with its workspace, as the worker's claim carries it", async () => {
    const claim = sessionClaim(
      await sessionOf({
        repositoryMode: "none",
        repositoryId: null,
        repoUrl: null,
        branch: null,
      }),
      await catalog(),
    );
    expect(claim.workspace).toEqual({ repository: null });
  });

  test("a session row's platform prompt rides on every claim of it; a row without one has none", async () => {
    const prompt = { revision: 1, text: "Be brief." };
    const row = {
      id: "s",
      owner_id: "owner-a",
      model: spec.model,
      spec_source: spec,
      legacy_runtime_configs: null,
      release_github: false,
      repo_url: REPOSITORY.url,
      repository_id: REPOSITORY_ID,
      repository_mode: "repository" as const,
      branch: REPOSITORY.branch,
      platform_prompt: prompt,
    };
    const resolved = await catalog();
    expect(
      sessionClaim(claimedSessionOf(row), resolved).runtime_config,
    ).toMatchObject({ platform_prompt: prompt });
    expect(
      sessionClaim(
        claimedSessionOf({ ...row, platform_prompt: null }),
        resolved,
      ).runtime_config,
    ).not.toHaveProperty("platform_prompt");
    // A row whose spec no longer parses holds no pin a claim could run.
    expect(claimedSessionOf({ ...row, spec_source: { nope: 1 } }).spec).toBe(
      null,
    );
  });

  test("the configs a session ran before its model moved are offered as the gateway offers them, under its cap", async () => {
    const resolved = await catalog();
    const base = sessionClaim(await sessionOf({}), resolved).runtime_config;
    const earlier = (model: string): RuntimeConfig => ({ ...base, model });
    const legacyConfigs = Array.from(
      { length: MAX_RESTORE_CONFIGS + 2 },
      (_, i) => earlier(`claude-earlier-${i}`),
    );
    const claims = restoreClaims(
      { ...(await sessionOf({ legacyConfigs })), id: "s" },
      resolved,
    );
    expect(claims.map(([key]) => key)).toEqual(
      Array.from({ length: MAX_RESTORE_CONFIGS }, (_, i) =>
        legacyConfigKey("s", i),
      ),
    );
    expect(claims[0]?.[1].runtime_config.model).toBe("claude-earlier-0");
    // The built-in github server costs one config more on each, and one on
    // the config the session runs.
    const attached = restoreClaims(
      {
        ...(await sessionOf({ legacyConfigs, githubAttached: true })),
        id: "s",
      },
      resolved,
    );
    expect(attached).toHaveLength(Math.floor((MAX_RESTORE_CONFIGS - 1) / 2));
    // The digests the image computes for them are the alternates it offers,
    // one or more for each.
    const image = imageOf(Object.fromEntries(claims));
    for (const [key] of claims) {
      expect(alternateDigests(image, [key]).length).toBeGreaterThan(0);
    }
  });

  test("a checkpoint no plan is asked for matches when its digest is one the image offers", () => {
    const runtime = {
      cliVersion: "2",
      engine: "claude",
      profileSha256: "a".repeat(64),
      sdkVersion: "1",
    };
    const sealed = { ...runtime, profileSha256: "b".repeat(64) };
    expect(sealedMatchesCandidates(sealed, runtime, ["b".repeat(64)])).toEqual({
      ok: true,
    });
    expect(sealedMatchesCandidates(runtime, runtime, [])).toEqual({ ok: true });
    const lost = sealedMatchesCandidates(sealed, runtime, ["c".repeat(64)]);
    expect(lost.ok).toBe(false);
    const rebuilt = sealedMatchesCandidates(
      { ...sealed, sdkVersion: "0" },
      runtime,
      ["b".repeat(64)],
    );
    expect(rebuilt).toMatchObject({ ok: false });
    expect(!rebuilt.ok && rebuilt.detail).toContain("sdkVersion");
    // Order and repeats in what is offered do not move the digest the gate keeps.
    expect(candidatesDigest(runtime, ["c".repeat(64), "b".repeat(64)])).toBe(
      candidatesDigest(runtime, [
        "b".repeat(64),
        "c".repeat(64),
        "b".repeat(64),
      ]),
    );
    expect(candidatesDigest(runtime, [])).not.toBe(
      candidatesDigest(runtime, ["b".repeat(64)]),
    );
  });

  test("an image that resumes an earlier digest scheme offers that scheme's digests too", () => {
    const image = {
      cliVersion: "2",
      engine: "claude",
      sdkVersion: "1",
      profiles: {
        s: {
          profileSha256: "a".repeat(64),
          legacyProfileSha256: "b".repeat(64),
          earlierSchemeProfileSha256s: ["c".repeat(64), "d".repeat(64)],
        },
      },
    };
    expect(alternateDigests(image, ["s"])).toEqual([
      "a".repeat(64),
      "b".repeat(64),
      "c".repeat(64),
      "d".repeat(64),
    ]);
  });

  test("an image of another CLI build makes the plan incompatible", async () => {
    const claim = sessionClaim(await sessionOf({}), await catalog());
    const objects = createMemoryCheckpointObjectStore({ versioned: true });
    const seeded = await seed(
      objects,
      [],
      undefined,
      imageClaimFingerprint(claim).profileSha256,
    );
    const { sessionId } = seeded.row;
    const other = parseImageRuntime(
      JSON.stringify({
        ...imageRuntimeOf({ [sessionId]: claim }),
        cliVersion: "9.9.9",
      }),
    );

    const result = await restorePlan(
      objects,
      pointerOf({
        ...seeded.row,
        manifestVersion: seeded.row.manifestVersion as string,
      }),
      seeded,
      planRuntime(seeded.manifest.runtime, other, sessionId),
    );
    expect(result.status).toBe("incompatible");
    if (result.status !== "incompatible") return;
    expect(describeMismatches(result.mismatches)).toBe(
      `cliVersion ${CLAUDE_RUNTIME_FINGERPRINT.cliVersion} → 9.9.9`,
    );
  });

  test("a session the image computed no digest for is not asked; no image asks with the sealed runtime", () => {
    const sealed = {
      ...CLAUDE_RUNTIME_FINGERPRINT,
      profileSha256: "a".repeat(64),
    };
    const image = imageOf({ refused: { principal: {} } });
    expect("error" in (image.profiles.refused ?? {})).toBe(true);
    expect(() => planRuntime(sealed, image, "refused")).toThrow(
      "the target image computed no profile digest: claim refused",
    );
    expect(() => planRuntime(sealed, image, "absent")).toThrow(
      "the target image was given no claim for this session",
    );
    expect(planRuntime(sealed, undefined, "any")).toBe(sealed);
  });

  test("an image runtime missing a field or not JSON is refused", () => {
    expect(() => parseImageRuntime("not json")).toThrow("is not JSON");
    expect(() =>
      parseImageRuntime(
        JSON.stringify({ cliVersion: "1", engine: "claude", profiles: {} }),
      ),
    ).toThrow("has no sdkVersion");
    expect(() =>
      parseImageRuntime(JSON.stringify(CLAUDE_RUNTIME_FINGERPRINT)),
    ).toThrow("has no profiles");
    expect(() =>
      parseImageRuntime(
        JSON.stringify({ ...CLAUDE_RUNTIME_FINGERPRINT, profiles: { s: {} } }),
      ),
    ).toThrow("has no profiles");
    expect(() => parseImageRuntime("null")).toThrow("has no cliVersion");
  });
});

type Pg = Awaited<ReturnType<typeof migratedPGlite>>;

/** How far the cleanup has a session: deleted within or past its restore days, or being purged. */
type Cleanup = "kept" | "due" | "purging";

const CLEANUP_VALUES: Record<Cleanup, string> = {
  kept: `'deleted', now() - interval '1 day', now() + interval '6 days', NULL`,
  due: `'deleted', now() - interval '8 days', now() - interval '1 day', NULL`,
  purging: `'purging', now() - interval '8 days', now() - interval '1 day', now() - interval '1 day'`,
};

/** A closed session, as the cleanup finds it. */
async function closedSession(
  client: Pg,
  sessionId: string,
  checkpointRevision: number,
) {
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, status, admission_state, checkpoint_revision)
     VALUES ($1, 'owner-overlap', 'https://example.invalid/app.git', $2, 'stopped', 'closed', $3)`,
    [sessionId, `session/${sessionId}`, checkpointRevision],
  );
}

async function cleanedUp(client: Pg, sessionId: string, cleanup: Cleanup) {
  await client.query(
    `INSERT INTO session_cleanups (session_id, state, deleted_at, purge_after, purge_claimed_at,
       notice_id, period_days, last_used_at, notified_at, slack_notice)
     VALUES ($1, ${CLEANUP_VALUES[cleanup]}, gen_random_uuid(), 30,
       now() - interval '45 days', now() - interval '15 days', 'sent')`,
    [sessionId],
  );
}

async function unrestorableIn(client: Pg): Promise<Set<string>> {
  const { rows } = await client.query<{ session_id: string }>(
    UNRESTORABLE_SESSIONS_SQL,
  );
  return new Set(rows.map((row) => row.session_id));
}

/** A variable verify-restore.sh sets, as its double-quoted text. */
async function verifyRestoreVariable(name: string): Promise<string> {
  const source = await readFile(
    join(import.meta.dir, "../scripts/verify-restore.sh"),
    "utf8",
  );
  const value = new RegExp(`\\n${name}="([^"]+)"`).exec(source)?.[1];
  if (value === undefined) throw new Error(`verify-restore.sh has no ${name}`);
  return value;
}

// verify-restore.sh keeps its query in the script; run it as written.
async function verifyRestoreQuery(): Promise<string> {
  const unrestorable = (await verifyRestoreVariable("UNRESTORABLE")).replaceAll(
    "$DEFER_REASON",
    await verifyRestoreVariable("DEFER_REASON"),
  );
  return (await verifyRestoreVariable("QUERY")).replaceAll(
    "$UNRESTORABLE",
    unrestorable,
  );
}

/** What is left open on a session, as the cleanup reads it at its restore days' end. */
type LeftOpen = "recovery" | "task recovery" | "nothing";

async function leftOpen(client: Pg, sessionId: string, open: LeftOpen) {
  if (open === "recovery" || open === "task recovery") {
    await client.query(
      `UPDATE sessions SET admission_state = 'recovery_required' WHERE id = $1`,
      [sessionId],
    );
  }
  if (open === "task recovery") {
    await client.query(
      `UPDATE sessions SET task_closing = $2::jsonb WHERE id = $1`,
      [sessionId, JSON.stringify(TASK_CLOSING_DEFAULT)],
    );
  }
}

describe("the session pointers a restore check reads", () => {
  const GIVEN_UP = "11111111-1111-4111-8111-111111111111";
  const LIVE = "22222222-2222-4222-8222-222222222222";
  const ROWLESS = "33333333-3333-4333-8333-333333333333";

  test("a pointer whose checkpoint was given up is not read; a live pointer and one with no row still are", async () => {
    const client = await migratedPGlite();
    try {
      const session = (id: string, revision: number) =>
        client.query(
          `INSERT INTO sessions (id, owner_id, repo_url, branch, status, admission_state, checkpoint_revision)
           VALUES ($1, 'owner-pointers', 'https://example.invalid/app.git', $2, 'stopped', 'stopped', $3)`,
          [id, `session/${id}`, revision],
        );
      const checkpoint = (id: string, revision: number) =>
        client.query(
          `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256)
           VALUES ($1, $2, $3, $4)`,
          [id, revision, `${id}/manifest.json`, `sha-${revision}`],
        );
      // The start that found the bucket empty gave this one up.
      await session(GIVEN_UP, 0);
      await checkpoint(GIVEN_UP, 0);
      expect(
        await forgetLostCheckpoints(
          drizzle(client) as never,
          new Date("2026-12-04T08:27:57.000Z"),
        ),
      ).toEqual({ held: [GIVEN_UP], unchanged: [] });
      await session(LIVE, 2);
      await checkpoint(LIVE, 2);
      await session(ROWLESS, 3);

      const rows = await client.query(await verifyRestoreQuery(), [], {
        rowMode: "array",
      });
      expect(rows.rows).toEqual([
        [LIVE, 2, `${LIVE}/manifest.json`, "sha-2", "", false, 1],
        [ROWLESS, 3, "", "", "", false, 1],
      ]);

      const plans = await client.query<{
        id: string;
        manifest_ref: string | null;
        revision: number;
      }>(SESSION_POINTERS_SQL);
      expect(
        plans.rows.map((row) => [row.id, row.revision, row.manifest_ref]),
      ).toEqual([
        [LIVE, 2, `${LIVE}/manifest.json`],
        [ROWLESS, 3, null],
      ]);
    } finally {
      await client.close();
    }
  });

  test("a session being purged or deleted past its restore days is not read; one deleted within them still is", async () => {
    const client = await migratedPGlite();
    try {
      const ids = {
        live: randomUUID(),
        kept: randomUUID(),
        due: randomUUID(),
        purging: randomUUID(),
      };
      for (const [name, id] of Object.entries(ids)) {
        // The pointer at revision 1, and revision 0 kept behind it.
        await closedSession(client, id, 1);
        for (const revision of [0, 1]) {
          await client.query(
            `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256)
             VALUES ($1, $2, $3, $4)`,
            [
              id,
              revision,
              `${id}/${revision}/manifest.json`,
              `sha-${revision}`,
            ],
          );
        }
        if (name !== "live") await cleanedUp(client, id, name as Cleanup);
      }
      const read = [ids.live, ids.kept].sort();

      expect([...(await unrestorableIn(client))]).toEqual(
        [ids.due, ids.purging].sort(),
      );
      const checked = await client.query<[string, number]>(
        await verifyRestoreQuery(),
        [],
        { rowMode: "array" },
      );
      expect(checked.rows.map(([id, revision]) => [id, revision])).toEqual(
        read.flatMap((id) => [
          [id, 0],
          [id, 1],
        ]),
      );
      const pointers = await client.query<{ id: string }>(SESSION_POINTERS_SQL);
      expect(pointers.rows.map((row) => row.id)).toEqual(read);
    } finally {
      await client.close();
    }
  });

  test("verify-restore.sh reads a decision still open as the cleanup does, binding nothing", async () => {
    expect(await verifyRestoreVariable("DEFER_REASON")).toBe(
      SESSION_DEFER_REASON_SQL,
    );
    expect(SESSION_DEFER_REASON_SQL).not.toContain("$");
  });

  test("a session deleted past its restore days that the purge could not take yet is read: a decision is open, or it is not closed; one closed with nothing open is not", async () => {
    const client = await migratedPGlite();
    try {
      const opens: Record<LeftOpen, string> = {
        recovery: randomUUID(),
        "task recovery": randomUUID(),
        nothing: randomUUID(),
      };
      for (const [open, id] of Object.entries(opens)) {
        await closedSession(client, id, 0);
        await client.query(
          `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256)
           VALUES ($1, 0, $2, 'sha-0')`,
          [id, `${id}/0/manifest.json`],
        );
        await cleanedUp(client, id, "due");
        await leftOpen(client, id, open as LeftOpen);
      }
      const { nothing, ...others } = opens;
      const read = Object.values(others).sort();

      expect([...(await unrestorableIn(client))]).toEqual([nothing]);
      const checked = await client.query<[string]>(
        await verifyRestoreQuery(),
        [],
        { rowMode: "array" },
      );
      expect(checked.rows.map(([id]) => id)).toEqual(read);
      const pointers = await client.query<{ id: string }>(SESSION_POINTERS_SQL);
      expect(pointers.rows.map((row) => row.id)).toEqual(read);
    } finally {
      await client.close();
    }
  });
});

async function archiveOf(
  objects: MemoryCheckpointObjectStore,
  sessionId: string,
): Promise<ArchiveRow> {
  const objectKey = `${SESSION_ARCHIVE_PREFIX}${sessionId}/events-1-2-${publishId().slice(0, 16)}.jsonl.gz`;
  return {
    table: "session_event_archives",
    sessionId,
    day: "2026-01-02",
    count: 1,
    ...(await heldObject(objects, objectKey)),
  };
}

async function heldObject(
  objects: MemoryCheckpointObjectStore,
  objectKey: string,
) {
  const bytes = new TextEncoder().encode('{"id":1}\n');
  const put = await objects.putImmutable(objectKey, bytes);
  if (put.outcome === "conflict" || put.version === undefined) {
    throw new Error("no version");
  }
  await objects.hold?.(objectKey, put.version);
  return {
    bytes: bytes.byteLength,
    objectKey,
    sha256: sha256Hex(bytes),
    versionId: put.version,
  };
}

/** The object step of the purge job, on the source bucket. */
function purgeObjectsOf(
  objects: MemoryCheckpointObjectStore,
  sessionId: string,
) {
  return createCheckpointCollector({
    codecs,
    collector: objects,
    objectProtection: "locked",
    objects,
    store: {
      listCheckpoints: async () => [{ revision: 0 }],
      markCollected: async () => {},
      markPurged: async () => {},
    } as never,
  }).purgeSession(sessionId);
}

describe("a backup that overlaps the session purge, restored", () => {
  type World = {
    source: MemoryCheckpointObjectStore;
    live: Seeded;
    kept: Seeded; // deleted, still within its restore days
    due: Seeded; // deleted past them: the purge job takes it
    keptArchive: ArchiveRow;
    dueArchive: ArchiveRow;
  };

  async function world(): Promise<World> {
    const source = createMemoryCheckpointObjectStore({ versioned: true });
    const live = await seed(source, [{ path: "a.txt", text: "a" }]);
    const kept = await seed(source, [{ path: "b.txt", text: "b" }]);
    const due = await seed(source, [{ path: "c.txt", text: "c" }]);
    return {
      source,
      live,
      kept,
      due,
      keptArchive: await archiveOf(source, kept.row.sessionId),
      dueArchive: await archiveOf(source, due.row.sessionId),
    };
  }

  const sessionsOf = (w: World) =>
    [w.live, w.kept, w.due].map((s) => s.row.sessionId);
  const dumpRowsOf = (w: World) => [w.live.row, w.kept.row, w.due.row];
  const dumpArchivesOf = (w: World) => [w.keptArchive, w.dueArchive];

  /** The database as pg_dump took it, with `due` where the cleanup had it then. */
  async function dumped(w: World, due: Cleanup | null): Promise<Pg> {
    const client = await migratedPGlite();
    for (const [seeded, cleanup] of [
      [w.live, null],
      [w.kept, "kept"],
      [w.due, due],
    ] as const) {
      const { row } = seeded;
      await closedSession(client, row.sessionId, row.revision);
      await client.query(
        `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256, manifest_version)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          row.sessionId,
          row.revision,
          row.manifestRef,
          row.manifestSha256,
          row.manifestVersion,
        ],
      );
      if (cleanup !== null) await cleanedUp(client, row.sessionId, cleanup);
    }
    for (const archive of dumpArchivesOf(w)) {
      await client.query(
        `INSERT INTO session_event_archives (session_id, from_id, through_id, object_key,
           version_id, sha256, event_count, bytes, last_created_at, last_occurred_at)
         VALUES ($1, 1, 2, $2, $3, $4, 1, $5, now(), now())`,
        [
          archive.sessionId,
          archive.objectKey,
          archive.versionId,
          archive.sha256,
          archive.bytes,
        ],
      );
    }
    return client;
  }

  /**
   * backup.sh after pg_dump: the object copy, then the capture of the rows
   * the live database still has (a purged session's are gone).
   */
  async function backUp(w: World, dir: string, purged: boolean) {
    await syncDown(w.source, dir);
    const rows = purged ? [w.live.row, w.kept.row] : dumpRowsOf(w);
    const archives = purged ? [w.keptArchive] : dumpArchivesOf(w);
    await captureCheckpointObjects({
      codecs,
      objects: w.source,
      objectsDir: dir,
      rows,
    });
    await captureArchiveObjects({
      objects: w.source,
      objectsDir: dir,
      rows: archives,
    });
  }

  /**
   * restore.sh's object half as checkpoint-pins-cli.ts repin runs it: the
   * upload without the manifests, the re-pin, then its object count.
   */
  async function restoreFrom(w: World, dir: string, client: Pg) {
    const unrestorable = await unrestorableIn(client);
    const rows = dumpRowsOf(w);
    const archiveRows = dumpArchivesOf(w);
    const restored = await restoredBucket();
    await syncUp(dir, restored, new Set(rows.map((row) => row.manifestRef)));
    const planned = await planRepin({
      codecs,
      objects: restored,
      objectsDir: dir,
      rows,
      unrestorable,
    });
    const archives = await planArchiveRepin({
      objects: restored,
      rows: archiveRows,
      unrestorable,
    });
    const repinned = await applyRepin({ objects: restored, planned });
    await applyArchiveRepin({ objects: restored, planned: archives });
    await carryUnrestorableManifests({
      objects: restored,
      objectsDir: dir,
      rows,
      unrestorable,
    });
    const restoredCount = restored
      .keys()
      .filter((key) => !key.startsWith("filler/")).length;
    return {
      restored,
      repinned,
      result: {
        checkpoints: planned.map((p) => p.row.sessionId).sort(),
        archives: archives.map((a) => a.row.sessionId).sort(),
        skipped: unrestorableRows(unrestorable, rows, archiveRows),
        objectCountMatches: restoredCount === (await filesUnder(dir)).length,
      },
    };
  }

  test("S0 with no session being purged or past its restore days, every row is re-pinned", async () => {
    await withDir(async (dir) => {
      const w = await world();
      const client = await dumped(w, null);
      try {
        await backUp(w, dir, false);
        const { result } = await restoreFrom(w, dir, client);
        expect(result).toEqual({
          checkpoints: sessionsOf(w).sort(),
          archives: [w.kept.row.sessionId, w.due.row.sessionId].sort(),
          skipped: { sessions: 0, checkpoints: 0, archives: 0 },
          objectCountMatches: true,
        });
      } finally {
        await client.close();
      }
    });
  });

  test.each([
    ["deleted past its restore days", "due"],
    ["being purged", "purging"],
  ] as const)(
    "S1 a session %s, purged between pg_dump and the object copy, is skipped; every other row is re-pinned",
    async (_, due) => {
      await withDir(async (dir) => {
        const w = await world();
        const client = await dumped(w, due);
        try {
          await purgeObjectsOf(w.source, w.due.row.sessionId);
          await backUp(w, dir, true);
          const { restored, repinned, result } = await restoreFrom(
            w,
            dir,
            client,
          );
          expect(result).toEqual({
            checkpoints: [w.live.row.sessionId, w.kept.row.sessionId].sort(),
            archives: [w.kept.row.sessionId],
            skipped: { sessions: 1, checkpoints: 1, archives: 1 },
            objectCountMatches: true,
          });
          for (const seeded of [w.live, w.kept]) {
            const row = repinned.find(
              (r) => r.sessionId === seeded.row.sessionId,
            );
            if (row === undefined) throw new Error("not re-pinned");
            const plan = await restorePlan(
              restored,
              pointerOf({ ...seeded.row, ...row }),
              seeded,
            );
            expect(plan.status).toBe("ready");
          }
        } finally {
          await client.close();
        }
      });
    },
  );

  test("S1 a session deleted within its restore days whose objects are gone still refuses the whole re-pin", async () => {
    await withDir(async (dir) => {
      const w = await world();
      const client = await dumped(w, null);
      try {
        await cleanedUp(client, w.due.row.sessionId, "kept");
        await purgeObjectsOf(w.source, w.due.row.sessionId);
        await backUp(w, dir, true);
        const refused = await restoreFrom(w, dir, client).catch((e) => e);
        expect(refused).toBeInstanceOf(CheckpointPinError);
        expect(String(refused.message)).toContain(w.due.row.sessionId);
      } finally {
        await client.close();
      }
    });
  });

  test("S3 a session deleted past its restore days with a recovery decision, not a task, which the cleanup puts back, is re-pinned and checked like any other", async () => {
    await withDir(async (dir) => {
      const w = await world();
      const client = await dumped(w, "due");
      try {
        await leftOpen(client, w.due.row.sessionId, "recovery");
        await backUp(w, dir, false);
        const { restored, repinned, result } = await restoreFrom(
          w,
          dir,
          client,
        );
        expect(result).toEqual({
          checkpoints: sessionsOf(w).sort(),
          archives: [w.kept.row.sessionId, w.due.row.sessionId].sort(),
          skipped: { sessions: 0, checkpoints: 0, archives: 0 },
          objectCountMatches: true,
        });
        const row = repinned.find((r) => r.sessionId === w.due.row.sessionId);
        if (row === undefined) throw new Error("not re-pinned");
        const plan = await restorePlan(
          restored,
          pointerOf({ ...w.due.row, ...row }),
          w.due,
        );
        expect(plan.status).toBe("ready");
        const checked = await client.query<[string]>(
          await verifyRestoreQuery(),
          [],
          { rowMode: "array" },
        );
        expect(checked.rows.map(([id]) => id)).toContain(w.due.row.sessionId);
      } finally {
        await client.close();
      }
    });
  });

  test("S2 objects gone, rows still there when backup.sh captures: the backup refuses", async () => {
    await withDir(async (dir) => {
      const w = await world();
      await purgeObjectsOf(w.source, w.due.row.sessionId);
      await syncDown(w.source, dir);
      const refused = await captureCheckpointObjects({
        codecs,
        objects: w.source,
        objectsDir: dir,
        rows: [w.live.row, w.kept.row],
      })
        .then(() =>
          captureArchiveObjects({
            objects: w.source,
            objectsDir: dir,
            rows: dumpArchivesOf(w),
          }),
        )
        .catch((e) => e);
      expect(refused).toBeInstanceOf(CheckpointPinError);
    });
  });

  test.each([
    ["deleted past its restore days, with its objects gone", "due", true],
    ["being purged, with its objects gone", "purging", true],
    ["deleted past its restore days, with its objects carried", "due", false],
  ] as const)(
    "the next purge run finishes a skipped session %s",
    async (_, due, purged) => {
      await withDir(async (dir) => {
        const w = await world();
        const client = await dumped(w, due);
        try {
          if (purged) await purgeObjectsOf(w.source, w.due.row.sessionId);
          await backUp(w, dir, purged);
          const { restored, result } = await restoreFrom(w, dir, client);
          expect(result.objectCountMatches).toBe(true);
          // The cleanup's last run is the backup's.
          await client.exec(
            "INSERT INTO session_cleanup_sweep (last_run_at) VALUES (now() - interval '3 days')",
          );
          await client.query(LEAVE_TO_PURGE_SQL);
          expect(
            (
              await client.query<{ session_id: string; state: string }>(
                "SELECT session_id, state FROM session_cleanups ORDER BY state",
              )
            ).rows,
            // One within its seven days stays booked: the API counts them anew.
          ).toEqual([
            { session_id: w.kept.row.sessionId, state: "deleted" },
            { session_id: w.due.row.sessionId, state: "purging" },
          ]);

          const db = drizzle(client, { schema });
          const bucket = bucketServer();
          const exit = await runSessionPurge({
            environment: {
              ...bucket.environment,
              CHECKPOINT_OBJECT_PROTECTION: "locked",
              DATABASE_URL: "postgres://unused",
            },
            logger: createLogger({ sinks: [{ write() {} }] }),
            connect: async () => ({
              db,
              objects: createCheckpointCollector({
                codecs,
                collector: restored,
                objectProtection: "locked",
                objects: restored,
                store: createPostgresCheckpointStore(db),
              }),
              close: async () => {},
            }),
          });
          await bucket.stop();
          expect(exit).toBe(0);

          const count = async (query: string) =>
            Number(
              (await client.query<{ n: number }>(query, [w.due.row.sessionId]))
                .rows[0]?.n,
            );
          expect(
            (
              await client.query<{ state: string }>(
                "SELECT state FROM session_cleanups WHERE session_id = $1",
                [w.due.row.sessionId],
              )
            ).rows[0]?.state,
          ).toBe("purged");
          expect(
            await count(
              "SELECT count(*)::int AS n FROM checkpoints WHERE session_id = $1",
            ),
          ).toBe(0);
          expect(
            await count(
              "SELECT count(*)::int AS n FROM session_event_archives WHERE session_id = $1",
            ),
          ).toBe(0);
          expect(
            restored.keys().filter((key) => key.includes(w.due.row.sessionId)),
          ).toEqual([]);
          // The session within its restore days is not the purge's.
          expect(
            await count(
              "SELECT count(*)::int AS n FROM checkpoints WHERE session_id <> $1",
            ),
          ).toBe(2);
        } finally {
          await client.close();
        }
      });
    },
  );
});

describe("the manifest a restore check is recorded against", () => {
  const bytes = new TextEncoder().encode("manifest");

  test("bytes that hash to the recorded value are bound to it", () => {
    expect(manifestBindingProblem(bytes, sha256Hex(bytes))).toBeNull();
  });

  test("other bytes under the same key are named, so no ok is kept for the row", () => {
    const other = new TextEncoder().encode("another manifest");
    expect(manifestBindingProblem(other, sha256Hex(bytes))).toBe(
      `manifest bytes hash to ${sha256Hex(other)}, the row records ${sha256Hex(bytes)}`,
    );
  });
});

describe("scripts/lib/checkpoint-pins-cli.ts, run as restore.sh and verify-restore.sh run it", () => {
  const CLI = join(import.meta.dir, "../scripts/lib/checkpoint-pins-cli.ts");
  const CATALOG_CONFIG = join(
    import.meta.dir,
    "../apps/control-host/src/api/catalog-config.ts",
  );
  const BUCKET = "claude-sessions";
  const IMAGE = "werft-worker:restore-test";

  /** What the script reaches outside itself for: the database and the bucket. */
  type Wiring = { pg: Pg; objects: MemoryCheckpointObjectStore };
  let wiring: Wiring | undefined;
  const wired = (): Wiring => {
    if (wiring === undefined) throw new Error("no CLI run is under way");
    return wiring;
  };

  // The script is not a function: it reads its arguments, environment,
  // database and bucket at the top level and ends in process.exit. Its
  // connections are swapped for the scenario's PGlite database and memory
  // bucket, and each run imports it afresh under its own query string.
  const swapped = [
    "@werft-ai/db/pool",
    "drizzle-orm/node-postgres",
    "@werft-ai/storage",
    CATALOG_CONFIG,
  ];
  const originals = new Map<string, Record<string, unknown>>();

  /** The three bucket reads a restore makes before it writes anything. */
  const bucketClient = {
    destroy() {},
    send: async (command: object) => {
      const name = command.constructor.name;
      if (name === "GetBucketVersioningCommand") return { Status: "Enabled" };
      if (name === "GetObjectLockConfigurationCommand") {
        return { ObjectLockConfiguration: { ObjectLockEnabled: "Enabled" } };
      }
      if (name === "GetBucketEncryptionCommand") {
        return {
          ServerSideEncryptionConfiguration: {
            Rules: [
              {
                ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" },
              },
            ],
          },
        };
      }
      if (name === "ListObjectVersionsCommand") {
        const all = await wired().objects.listVersions("");
        return {
          Versions: all.map(({ key, version }) => ({
            ETag: version,
            Key: key,
            VersionId: version,
          })),
        };
      }
      throw new Error(`the bucket was asked for ${name}`);
    },
  };

  /** pg's Pool, as far as the script uses it, over the scenario's PGlite. */
  function poolOver(pg: Pg) {
    const query = async (sql: string, params?: unknown[]) => {
      const result = await pg.query(sql, params);
      return {
        rows: result.rows,
        rowCount: result.affectedRows ?? result.rows.length,
      };
    };
    return {
      query,
      connect: async () => ({ query, release() {} }),
      end: async () => {},
    };
  }

  beforeAll(async () => {
    for (const specifier of swapped) {
      originals.set(specifier, { ...(await import(specifier)) });
    }
    const original = (specifier: string) => originals.get(specifier);
    mock.module("@werft-ai/db/pool", () => ({
      ...original("@werft-ai/db/pool"),
      createEnforcedPool: () => poolOver(wired().pg),
    }));
    mock.module("drizzle-orm/node-postgres", () => ({
      ...original("drizzle-orm/node-postgres"),
      drizzle: () => drizzle(wired().pg, { schema }),
    }));
    mock.module("@werft-ai/storage", () => ({
      ...original("@werft-ai/storage"),
      createStorageS3Client: () => bucketClient,
      createCheckpointObjectStore: () => wired().objects,
    }));
    // The catalog is the installation's settings. They are read as the script
    // reads them; what the scenario's sessions are pinned to is not under test.
    mock.module(CATALOG_CONFIG, () => ({
      ...original(CATALOG_CONFIG),
      databaseCatalog: async (options: unknown) => {
        const read = original(CATALOG_CONFIG)?.databaseCatalog as (
          options: unknown,
        ) => Promise<unknown>;
        await read(options);
        return testCatalog({ repositories: {} });
      },
    }));
  });

  afterAll(() => {
    for (const [specifier, original] of originals) {
      mock.module(specifier, () => original);
    }
  });

  class Exit extends Error {
    constructor(readonly code: number) {
      super(`exit ${code}`);
    }
  }

  /** The image runtime the script asks docker for, from the real image-runtime code. */
  function fakeDocker(
    imageId: string,
    realSpawn: typeof Bun.spawn,
    build: Record<string, string>,
  ) {
    return (...args: unknown[]) => {
      const [command, options = {}] = args as [string[], { stdin?: Blob }];
      // The plan check runs git too, through the same spawn.
      if (!Array.isArray(command) || command[0] !== "docker") {
        return (realSpawn as (...all: unknown[]) => unknown)(...args);
      }
      const answer = async (): Promise<string> => {
        if (command[1] === "image") return `${imageId}\n`;
        if (command[1] === "run" && options.stdin !== undefined) {
          return JSON.stringify({
            ...imageRuntimeOf(JSON.parse(await options.stdin.text())),
            ...build,
          });
        }
        throw new Error(`docker ${command.slice(1).join(" ")}`);
      };
      const text = answer();
      const stream = (value: Promise<string>) =>
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode(await value));
            controller.close();
          },
        });
      return {
        stdout: stream(text),
        stderr: stream(Promise.resolve("")),
        exited: text.then(() => 0),
      };
    };
  }

  let runs = 0;

  /** One run of the script: what it printed and the code it ended with. */
  async function runCli(
    args: string[],
    scenario: Wiring,
    {
      docker = false,
      build = {},
    }: { docker?: boolean; build?: Record<string, string> } = {},
  ) {
    wiring = scenario;
    const stdout: string[] = [];
    const stderr: string[] = [];
    const environment = {
      AWS_ACCESS_KEY_ID: "unused",
      AWS_REGION: "ap-northeast-1",
      AWS_SECRET_ACCESS_KEY: "unused",
      DATABASE_URL: "postgres://unused",
      S3_BUCKET: BUCKET,
    };
    const before = Object.fromEntries(
      Object.keys(environment).map((name) => [name, process.env[name]]),
    );
    const saved = {
      argv: process.argv,
      exit: process.exit,
      log: console.log,
      error: console.error,
    };
    const realSpawn = Bun.spawn;
    const spawn = docker
      ? spyOn(Bun, "spawn").mockImplementation(
          fakeDocker(
            `sha256:${randomBytes(32).toString("hex")}`,
            realSpawn,
            build,
          ) as never,
        )
      : undefined;
    Object.assign(process.env, environment);
    process.argv = ["bun", CLI, ...args];
    process.exit = ((code?: number) => {
      throw new Exit(code ?? 0);
    }) as never;
    console.log = (...line: unknown[]) => {
      stdout.push(line.join(" "));
    };
    console.error = (...line: unknown[]) => {
      stderr.push(line.join(" "));
    };
    let exitCode: number | undefined;
    try {
      runs += 1;
      await import(`${CLI}?run=${runs}`);
    } catch (error) {
      if (!(error instanceof Exit)) throw error;
      exitCode = error.code;
    } finally {
      process.argv = saved.argv;
      process.exit = saved.exit;
      console.log = saved.log;
      console.error = saved.error;
      spawn?.mockRestore();
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
    }
    if (exitCode === undefined) throw new Error("the script did not exit");
    return { exitCode, stdout, stderr };
  }

  const spec = testSpecSource();
  const catalog = testCatalog({ repositories: {} });
  const pinnedRow = (id: string) => ({
    id,
    owner_id: "owner-cli",
    model: spec.model,
    spec_source: spec,
    legacy_runtime_configs: null,
    release_github: false,
    repo_url: null,
    repository_id: null,
    repository_mode: "none" as const,
    branch: null,
    platform_prompt: null,
  });

  /**
   * A backup of three sessions, restored into a fresh bucket: `live`, `kept`
   * (deleted, within its restore days) and `due`, which `cleanup` puts past
   * them or into the purge. pg_dump saw every row; the purge then took `due`'s
   * objects before the object copy, so the backup holds none of them.
   * With `withFallback`, `live` also keeps an earlier checkpoint (revision 0)
   * under its pointer (revision 1): the row a restore may fall back to.
   */
  async function scenario(
    dir: string,
    cleanup: Cleanup | null,
    withFallback = false,
  ) {
    const purged = cleanup !== null;
    const source = createMemoryCheckpointObjectStore({ versioned: true });
    const profile = imageClaimFingerprint(
      sessionClaim(claimedSessionOf(pinnedRow(randomUUID())), catalog),
    ).profileSha256;
    const liveSession = randomUUID();
    const earlier = withFallback
      ? await seed(
          source,
          [{ path: "e.txt", text: "e" }],
          undefined,
          profile,
          [],
          {
            sessionId: liveSession,
            revision: 0,
          },
        )
      : undefined;
    const live = await seed(
      source,
      [{ path: "a.txt", text: "a" }],
      undefined,
      profile,
      [],
      { sessionId: liveSession, revision: withFallback ? 1 : 0 },
    );
    const kept = await seed(
      source,
      [{ path: "b.txt", text: "b" }],
      undefined,
      profile,
    );
    const due = await seed(
      source,
      [{ path: "c.txt", text: "c" }],
      undefined,
      profile,
    );
    const keptArchive = await archiveOf(source, kept.row.sessionId);
    const dueArchive = await archiveOf(source, due.row.sessionId);

    const pg = await migratedPGlite();
    for (const [seeded, cleanedAs] of [
      [live, null],
      [kept, "kept"],
      [due, cleanup],
    ] as const) {
      const { row } = seeded;
      await pg.query(
        `INSERT INTO sessions (id, owner_id, status, admission_state, checkpoint_revision, repository_mode, ${SESSION_PIN_SQL_COLUMNS})
         VALUES ($1, 'owner-cli', 'stopped', 'closed', $2, 'none', ${sessionPinSqlValues()})`,
        [row.sessionId, row.revision],
      );
      await pg.query(
        `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256, manifest_version)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          row.sessionId,
          row.revision,
          row.manifestRef,
          row.manifestSha256,
          row.manifestVersion,
        ],
      );
      if (cleanedAs !== null) await cleanedUp(pg, row.sessionId, cleanedAs);
    }
    if (earlier !== undefined) {
      await pg.query(
        `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256, manifest_version)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          earlier.row.sessionId,
          earlier.row.revision,
          earlier.row.manifestRef,
          earlier.row.manifestSha256,
          earlier.row.manifestVersion,
        ],
      );
    }
    for (const archive of [keptArchive, dueArchive]) {
      await pg.query(
        `INSERT INTO session_event_archives (session_id, from_id, through_id, object_key,
           version_id, sha256, event_count, bytes, last_created_at, last_occurred_at)
         VALUES ($1, 1, 2, $2, $3, $4, 1, $5, now(), now())`,
        [
          archive.sessionId,
          archive.objectKey,
          archive.versionId,
          archive.sha256,
          archive.bytes,
        ],
      );
    }
    const calls = await heldObject(
      source,
      `model-call-archive/${randomUUID()}/2026-01-02/calls-${publishId()}.jsonl.gz`,
    );
    await pg.query(
      `INSERT INTO model_call_archives (workspace_id, day, part, object_key, version_id,
         sha256, call_count, bytes, first_ended_at, last_ended_at, named_ids)
       VALUES (gen_random_uuid(), '2026-01-02', 1, $1, $2, $3, 1, $4, now(), now(), '{}')`,
      [calls.objectKey, calls.versionId, calls.sha256, calls.bytes],
    );

    if (purged) await purgeObjectsOf(source, due.row.sessionId);
    await syncDown(source, dir);
    await captureCheckpointObjects({
      codecs,
      objects: source,
      objectsDir: dir,
      rows: [
        ...(earlier === undefined ? [] : [earlier.row]),
        ...(purged ? [live.row, kept.row] : [live.row, kept.row, due.row]),
      ],
    });
    await captureArchiveObjects({
      objects: source,
      objectsDir: dir,
      rows: purged ? [keptArchive] : [keptArchive, dueArchive],
    });
    const objects = await restoredBucket();
    await syncUp(
      dir,
      objects,
      new Set(
        [...(earlier === undefined ? [] : [earlier]), live, kept, due].map(
          (seeded) => seeded.row.manifestRef,
        ),
      ),
    );
    return {
      pg,
      objects,
      live: live.row.sessionId,
      kept: kept.row.sessionId,
      due: due.row.sessionId,
      dueSha256: due.row.manifestSha256,
      calls,
    };
  }

  const SKIPPED_LINE =
    "repin: skipped 1 session(s) no restore brings back (being purged, or deleted past their restore days): 1 checkpoint row(s) and 1 archive row(s) stay unpinned for the next purge run to finish";

  test.each([
    ["deleted past its restore days", "due"],
    ["being purged", "purging"],
  ] as const)(
    "repin says on one stderr line how many sessions, checkpoint rows and archive rows a session %s left unpinned",
    async (_, cleanup) => {
      await withDir(async (dir) => {
        const w = await scenario(dir, cleanup);
        try {
          const run = await runCli(["repin", dir], w);
          expect(run.stderr).toEqual([SKIPPED_LINE]);
          expect(run.exitCode).toBe(0);
          expect(run.stdout.map((line) => JSON.parse(line))).toEqual([
            {
              checkpoints: 2,
              archives: 2,
              skipped: { sessions: 1, checkpoints: 1, archives: 1 },
            },
          ]);
          // The skipped session's row stays as the dump had it.
          const rows = await w.pg.query<{ manifest_sha256: string }>(
            "SELECT manifest_sha256 FROM checkpoints WHERE session_id = $1",
            [w.due],
          );
          expect(rows.rows.map((row) => row.manifest_sha256)).toEqual([
            w.dueSha256,
          ]);
        } finally {
          await w.pg.close();
        }
      });
    },
  );

  test("repin with no session left out prints no stderr line", async () => {
    await withDir(async (dir) => {
      const w = await scenario(dir, null);
      try {
        const run = await runCli(["repin", dir], w);
        expect(run.stderr).toEqual([]);
        expect(run.exitCode).toBe(0);
        expect(run.stdout.map((line) => JSON.parse(line))).toEqual([
          {
            checkpoints: 3,
            archives: 3,
            skipped: { sessions: 0, checkpoints: 0, archives: 0 },
          },
        ]);
        // What a console of the restored server reads a moved day by.
        const { rows } = await w.pg.query<{ version_id: string }>(
          "SELECT version_id FROM model_call_archives",
        );
        const version = rows[0]?.version_id;
        expect(version).not.toBe(w.calls.versionId);
        const bytes = await w.objects.get(w.calls.objectKey, version);
        expect(bytes && sha256Hex(bytes)).toBe(w.calls.sha256);
      } finally {
        await w.pg.close();
      }
    });
  });

  test("a database of a release from before model calls were moved is read without their table", async () => {
    await withDir(async (dir) => {
      const w = await scenario(dir, null);
      try {
        await w.pg.exec("DROP TABLE model_call_archives");
        const run = await runCli(["repin", dir], w);
        expect(run.exitCode).toBe(0);
        expect(JSON.parse(run.stdout[0] ?? "")).toMatchObject({ archives: 2 });
      } finally {
        await w.pg.close();
      }
    });
  });

  // After a rollback to a release that carries the bucket and leaves the rows
  // of moved model calls: the same bytes under new versions, none held.
  describe("repin-moved-calls", () => {
    const FILES = 3;
    async function rolledBack() {
      const before = createMemoryCheckpointObjectStore({ versioned: true });
      const objects = await restoredBucket();
      const pg = await migratedPGlite();
      const files = [];
      for (let part = 1; part <= FILES; part += 1) {
        const file = await heldObject(
          before,
          `model-call-archive/w/2026-01-02/calls-${part}.jsonl.gz`,
        );
        const bytes = await before.get(file.objectKey, file.versionId);
        if (bytes === undefined) throw new Error("no file");
        await pg.query(
          `INSERT INTO model_call_archives (workspace_id, day, part, object_key, version_id,
             sha256, call_count, bytes, first_ended_at, last_ended_at, named_ids)
           VALUES (gen_random_uuid(), '2026-01-02', $1, $2, $3, $4, 1, $5, now(), now(), '{}')`,
          [part, file.objectKey, file.versionId, file.sha256, file.bytes],
        );
        files.push({ ...file, content: bytes });
      }
      const put = async (key: string, bytes: Uint8Array) => {
        await objects.overwrite(key, bytes);
        return (await objects.head(key))?.version as string;
      };
      const named = async () =>
        (
          await pg.query<{ version_id: string }>(
            "SELECT version_id FROM model_call_archives ORDER BY object_key",
          )
        ).rows.map((row) => row.version_id);
      return { files, named, objects, pg, put };
    }
    type RolledBack = Awaited<ReturnType<typeof rolledBack>>;
    const withRolledBack = async (run: (w: RolledBack) => Promise<void>) => {
      const w = await rolledBack();
      try {
        await run(w);
      } finally {
        await w.pg.close();
      }
    };

    test("names and holds the version every file has now, leaves one that is right, and does nothing when run again", async () => {
      await withRolledBack(async (w) => {
        const versions: string[] = [];
        for (const file of w.files)
          versions.push(await w.put(file.objectKey, file.content));
        // The first is right already, under a version that is not the newest.
        const [right] = w.files;
        if (right === undefined) throw new Error("no file");
        await w.objects.hold?.(right.objectKey, versions[0] as string);
        await w.pg.query(
          "UPDATE model_call_archives SET version_id = $1 WHERE object_key = $2",
          [versions[0], right.objectKey],
        );
        await w.put(right.objectKey, new TextEncoder().encode("later"));

        const first = await runCli(["repin-moved-calls"], w);
        expect(first.stderr).toEqual([]);
        expect(first.stdout).toEqual([
          "3 moved file(s): 2 put right, 1 already right",
        ]);
        expect(first.exitCode).toBe(0);
        expect(await w.named()).toEqual(versions);
        for (const [index, file] of w.files.entries())
          expect(
            (await w.objects.head(file.objectKey, versions[index]))?.held,
          ).toBe(true);

        const again = await runCli(["repin-moved-calls"], w);
        expect(again.stdout).toEqual([
          "3 moved file(s): 0 put right, 3 already right",
        ]);
        expect(await w.named()).toEqual(versions);
      });
    });

    test.each(["altered", "missing"])(
      "names a file that is %s and changes nothing of the others",
      async (how) => {
        await withRolledBack(async (w) => {
          const [bad, ...good] = w.files;
          if (bad === undefined) throw new Error("no file");
          if (how === "altered")
            await w.put(bad.objectKey, new TextEncoder().encode("other"));
          for (const file of good) await w.put(file.objectKey, file.content);

          const run = await runCli(["repin-moved-calls"], w);
          expect(run.exitCode).toBe(1);
          expect(run.stderr.join("\n")).toContain(bad.objectKey);
          for (const file of good) {
            expect(run.stderr.join("\n")).not.toContain(file.objectKey);
            expect((await w.objects.head(file.objectKey))?.held).not.toBe(true);
          }
          expect(await w.named()).toEqual(w.files.map((f) => f.versionId));
        });
      },
    );

    test("a file the bucket lacks is put back from a backup, whatever else the backup holds", async () => {
      await withDir(async (dir) => {
        await withRolledBack(async (w) => {
          const [gone, altered, ...there] = w.files;
          if (gone === undefined || altered === undefined)
            throw new Error("no file");
          for (const file of there) await w.put(file.objectKey, file.content);
          const keep = async (objectKey: string, bytes: Uint8Array) => {
            await mkdir(dirname(join(dir, objectKey)), { recursive: true });
            await writeFile(join(dir, objectKey), bytes);
          };
          await keep(gone.objectKey, gone.content);
          await keep(altered.objectKey, new TextEncoder().encode("other"));

          const short = await runCli(["repin-moved-calls", dir], w);
          expect(short.exitCode).toBe(1);
          expect(short.stderr.join("\n")).toContain(
            `${altered.objectKey} is not in the bucket`,
          );
          expect(short.stderr.join("\n")).not.toContain(gone.objectKey);
          expect(await w.objects.head(altered.objectKey)).toBeUndefined();

          await keep(altered.objectKey, altered.content);
          expect((await runCli(["repin-moved-calls", dir], w)).exitCode).toBe(
            0,
          );
          for (const [index, version] of (await w.named()).entries())
            expect(
              await w.objects.get(w.files[index]?.objectKey ?? "", version),
            ).toEqual(w.files[index]?.content);
        });
      });
    });

    test("files given up as lost are the listed ones alone, the others open again, and no later step looks for them", async () => {
      await withDir(async (dir) => {
        await withRolledBack(async (w) => {
          const [gone, ...there] = w.files;
          if (gone === undefined) throw new Error("no file");
          const now: string[] = [];
          for (const file of there)
            now.push(await w.put(file.objectKey, file.content));
          await w.pg.exec("SET session_replication_role = replica");
          await w.pg.query(
            `INSERT INTO session_event_archives (session_id, from_id, through_id, object_key,
               version_id, sha256, event_count, bytes, last_created_at, last_occurred_at)
             VALUES (gen_random_uuid(), 1, 9, 'session-archive/s/events-1-9.jsonl.gz', 'gone', $1, 7, 1,
               '2026-01-04T23:30:00Z', '2026-01-04T23:30:00Z')`,
            [gone.sha256],
          );
          const lost = [
            "session-archive/s/events-1-9.jsonl.gz 2026-01-04 7 events",
            `${gone.objectKey} 2026-01-02 1 calls`,
          ];
          const listed = await runCli(["lost-files"], w);
          expect(listed.stdout).toEqual(lost);
          expect(listed.exitCode).toBe(0);

          const list = join(dir, "list");
          await writeFile(list, `${lost[0]}\n`);
          const refused = await runCli(["give-up-lost-files", list], w);
          expect(refused.exitCode).toBe(1);
          expect(refused.stderr.join("\n")).toContain(gone.objectKey);
          expect(await w.named()).toEqual(w.files.map((f) => f.versionId));

          await writeFile(list, `${lost.join("\n")}\n`);
          expect((await runCli(["give-up-lost-files", list], w)).exitCode).toBe(
            0,
          );
          expect(await w.named()).toEqual([LOST_VERSION, ...now]);
          for (const [index, file] of there.entries())
            expect(
              (await w.objects.head(file.objectKey, now[index]))?.held,
            ).toBe(true);
          expect((await runCli(["lost-files"], w)).stdout).toEqual([]);
          const backup = await runCli(["capture", dir], w);
          expect(JSON.parse(backup.stdout[0] ?? "")).toMatchObject({
            archives: there.length,
          });
        });
      });
    });

    const answered = (name: string, httpStatusCode?: number) =>
      Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });
    test.each([
      [
        "a refused connection",
        Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        }),
      ],
      ["a timeout", answered("TimeoutError")],
      ["a 500", answered("InternalError", 500)],
      ["a 503", answered("SlowDown", 503)],
      ["a 403", answered("AccessDenied", 403)],
    ])("%s is no lost file: none is listed or marked", async (_, error) => {
      await withDir(async (dir) => {
        await withRolledBack(async (w) => {
          const [first, ...others] = w.files;
          if (first === undefined) throw new Error("no file");
          await w.put(first.objectKey, first.content);
          const list = join(dir, "list");
          await writeFile(
            list,
            w.files.map((f) => `${f.objectKey} 2026-01-02 1 calls\n`).join(""),
          );
          const { head, get, stream } = w.objects;
          const real = { head, get, stream };
          for (const asked of ["head", "get", "stream"] as const) {
            Object.assign(w.objects, real, {
              [asked]: async () => {
                throw error;
              },
            });
            // The others are gone: a run that went on would list them.
            expect(others.length).toBeGreaterThan(0);
            for (const args of [["lost-files"], ["give-up-lost-files", list]])
              expect(await runCli(args, w)).toMatchObject({
                exitCode: 1,
                stdout: [],
                stderr: [expect.stringContaining(error.message)],
              });
          }
          Object.assign(w.objects, real);
          expect(await w.named()).toEqual(w.files.map((f) => f.versionId));
          // Answered again, the same files are found and lost.
          expect((await runCli(["lost-files"], w)).stdout).toHaveLength(
            others.length,
          );
        });
      });
    });

    test("a file whose row was put right while the files were read is not marked lost, nor is any other", async () => {
      await withDir(async (dir) => {
        await withRolledBack(async (w) => {
          const [first] = w.files;
          if (first === undefined) throw new Error("no file");
          const list = join(dir, "list");
          await writeFile(
            list,
            `${(await runCli(["lost-files"], w)).stdout.join("\n")}\n`,
          );
          const { head } = w.objects;
          w.objects.head = async (...asked) => {
            await w.pg.query(
              "UPDATE model_call_archives SET version_id = 'put right' WHERE object_key = $1",
              [first.objectKey],
            );
            return head.apply(w.objects, asked);
          };
          const run = await runCli(["give-up-lost-files", list], w);
          expect(run.exitCode).toBe(1);
          expect(run.stderr.join("\n")).toContain(
            "changed while it was re-pinned",
          );
          expect(await w.named()).toEqual(
            w.files.map((f) => (f === first ? "put right" : f.versionId)),
          );
        });
      });
    });

    test("a run that stopped between the holds and the rows is finished by the next", async () => {
      await withRolledBack(async (w) => {
        const versions: string[] = [];
        for (const file of w.files) {
          const version = await w.put(file.objectKey, file.content);
          await w.objects.hold?.(file.objectKey, version);
          versions.push(version);
        }
        expect((await runCli(["repin-moved-calls"], w)).exitCode).toBe(0);
        expect(await w.named()).toEqual(versions);
      });
    });
  });

  /** repin, then verify-restore.sh --image's plans with --record, on the same restored bucket. */
  async function restoredAndChecked(cleanup: Cleanup, withFallback = false) {
    let checked:
      | {
          run: Awaited<ReturnType<typeof runCli>>;
          w: Awaited<ReturnType<typeof scenario>>;
          recorded: string[];
          checks: string[];
        }
      | undefined;
    await withDir(async (dir) => {
      const w = await scenario(dir, cleanup, withFallback);
      try {
        const repinned = await runCli(["repin", dir], w);
        expect(repinned.exitCode).toBe(0);
        const run = await runCli(["plans", "--image", IMAGE, "--record"], w, {
          docker: true,
        });
        const recorded = await w.pg.query<{ session_id: string }>(
          "SELECT DISTINCT session_id FROM checkpoint_restore_check ORDER BY 1",
        );
        const checks = await w.pg.query<{
          session_id: string;
          revision: number;
        }>(
          "SELECT session_id, revision FROM checkpoint_restore_check ORDER BY 1, 2",
        );
        checked = {
          run,
          w,
          recorded: recorded.rows.map((r) => r.session_id),
          checks: checks.rows.map((r) => `${r.session_id}@${r.revision}`),
        };
      } finally {
        await w.pg.close();
      }
    });
    if (checked === undefined) throw new Error("the restore was not checked");
    return checked;
  }

  test.each([
    ["deleted past its restore days", "due"],
    ["being purged", "purging"],
  ] as const)(
    "plans neither reads nor records the checkpoint or archive rows of a session %s",
    async (_, cleanup) => {
      const { run, w, recorded } = await restoredAndChecked(cleanup);
      expect(run.stdout.filter((line) => line.includes(w.due))).toEqual([]);
      expect(run.stdout.filter((line) => line.startsWith("FAIL"))).toEqual([]);
      expect(run.stderr).toEqual([
        "verify: 2 of 2 plans",
        "verify: 2 of 2 archives",
      ]);
      expect(run.exitCode).toBe(0);
      expect(recorded).not.toContain(w.due);
    },
  );

  test("plans still reads the pointer and the archive of a session deleted within its restore days, and records it", async () => {
    const { run, w, recorded } = await restoredAndChecked("due");
    expect(
      run.stdout.filter((line) => line.startsWith(`PASS ${w.kept}@0 plan`)),
    ).toHaveLength(1);
    expect(
      run.stdout.filter((line) => line.startsWith("PASS archive ")).sort(),
    ).toEqual([
      `PASS archive ${w.calls.objectKey}: read back and held`,
      expect.stringContaining(`PASS archive session-archive/${w.kept}/`),
    ]);
    expect(recorded).toEqual([w.live, w.kept].sort());
    expect(run.exitCode).toBe(0);
  });

  test("plans reads and records the fallback checkpoint a session no restore skips keeps under its pointer", async () => {
    const { run, w, recorded, checks } = await restoredAndChecked("due", true);
    expect(run.stdout).toContain(
      `PASS ${w.live}@0 fallback: sealed under a digest the image offers`,
    );
    expect(
      run.stdout.filter((line) => line.startsWith(`PASS ${w.live}@1 plan`)),
    ).toHaveLength(1);
    expect(run.stdout.filter((line) => line.startsWith("FAIL"))).toEqual([]);
    expect(run.stdout.filter((line) => line.includes(w.due))).toEqual([]);
    expect(checks).toContain(`${w.live}@0`);
    expect(checks).toContain(`${w.live}@1`);
    expect(recorded).not.toContain(w.due);
    expect(run.exitCode).toBe(0);
  });

  test("plans handed the file of an earlier run read only the manifests again, until the image is another build or an object is gone", async () => {
    await withDir(async (dir) => {
      const w = await scenario(dir, null);
      try {
        expect((await runCli(["repin", dir], w)).exitCode).toBe(0);
        const file = join(dir, "read");
        await writeFile(file, "");
        const plans = async (build: Record<string, string> = {}) => {
          w.objects.resetReads();
          const { exitCode, stdout } = await runCli(
            ["plans", "--image", IMAGE, "--read", file],
            w,
            { build, docker: true },
          );
          const reads = [...new Set(w.objects.reads())];
          return {
            exitCode,
            other: reads.filter((key) => !key.endsWith("manifest.json")),
            stdout,
          };
        };
        const first = await plans();
        expect(first.exitCode).toBe(0);
        expect(first.other).not.toEqual([]);
        expect(await plans()).toEqual({ ...first, other: [] });

        const later = await plans({ cliVersion: "9.9.9" });
        expect(later.exitCode).toBe(5);
        expect(later.stdout.join("\n")).toContain("incompatible with");

        const [bundle] = await w.objects.listVersions(
          `sessions/${w.live}/checkpoints/`,
        );
        if (bundle === undefined) throw new Error("nothing stored");
        await w.objects.purge(bundle);
        const gone = await plans();
        expect(gone.exitCode).toBe(5);
        expect(
          gone.stdout.filter((line) => line.startsWith("FAIL")).join("\n"),
        ).toContain(w.live);
      } finally {
        await w.pg.close();
      }
    });
  });

  test("the upgrade gate's plans hold a pointer of an earlier build the image's release names to its own build, and only those", async () => {
    await withDir(async (dir) => {
      const w = await scenario(dir, null);
      try {
        expect((await runCli(["repin", dir], w)).exitCode).toBe(0);
        // The target image is a later build; the checkpoints were sealed on
        // CLAUDE_RUNTIME_FINGERPRINT's.
        const later = { sdkVersion: "9.9.8", cliVersion: "9.9.9" };
        const plans = (extra: string[]) =>
          runCli(["plans", "--image", IMAGE, ...extra], w, {
            docker: true,
            build: later,
          });
        const listed = join(dir, "restorable.json");
        await writeFile(
          listed,
          JSON.stringify([
            {
              sdkVersion: CLAUDE_RUNTIME_FINGERPRINT.sdkVersion,
              cliVersion: CLAUDE_RUNTIME_FINGERPRINT.cliVersion,
            },
          ]),
        );
        const resumed = await plans(["--restorable-runtimes", listed]);
        expect(
          resumed.stdout.filter((line) => line.startsWith("FAIL")),
        ).toEqual([]);
        expect(
          resumed.stdout.filter((line) =>
            line.startsWith(`PASS ${w.live}@0 plan`),
          ),
        ).toHaveLength(1);
        expect(resumed.exitCode).toBe(0);

        const unlisted = await plans([]);
        expect(
          unlisted.stdout.filter((line) =>
            line.startsWith(
              `FAIL ${w.live}@0 plan: incompatible with the target image (checkpoint → image): `,
            ),
          ),
        ).toHaveLength(1);
        expect(unlisted.exitCode).toBe(5);

        const other = join(dir, "other.json");
        await writeFile(
          other,
          JSON.stringify([{ sdkVersion: "0.0.1", cliVersion: "0.0.1" }]),
        );
        expect((await plans(["--restorable-runtimes", other])).exitCode).toBe(
          5,
        );

        // A list naming the image's own build is not a list of earlier ones.
        const ownBuild = join(dir, "own-build.json");
        await writeFile(
          ownBuild,
          JSON.stringify([{ sdkVersion: "9.9.8", cliVersion: "9.9.9" }]),
        );
        const refused = await plans(["--restorable-runtimes", ownBuild]);
        expect(refused.exitCode).toBe(1);
        expect(refused.stderr.join("\n")).toContain(
          "restorableRuntimes must be {sdkVersion, cliVersion} builds other than its own",
        );
      } finally {
        await w.pg.close();
      }
    });
  });

  // An upgrade checks before it migrates: this release's code reads the
  // database an earlier one left. Whatever a later migration adds is missing
  // from the oldest of these too, so a read of it on this path fails here. The
  // same sessions are read again once the migrations went over them.
  describe.each([
    ["v0.8.0", "20261229051054_session_file_origins"],
    ["v0.10.0", "20261231104153_unused_tables_and_columns_go"],
  ] as const)("on the schema of %s", (_, lastMigration) => {
    let pg: PGlite;
    let objects: MemoryCheckpointObjectStore;
    let goesOn: string;
    let cannot: string;

    beforeAll(async () => {
      const folder = migrationsThrough(lastMigration);
      try {
        pg = new PGlite();
        await migrate(drizzle(pg), { migrationsFolder: folder });
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
      objects = createMemoryCheckpointObjectStore({ versioned: true });
      const { profileSha256 } = imageClaimFingerprint(
        sessionClaim(claimedSessionOf(pinnedRow(randomUUID())), catalog),
      );
      const withOutput = async (profile: string | undefined) => {
        const { row } = await seed(objects, [], undefined, profile, [
          { path: "out/report.md", text: "# report" },
        ]);
        await pg.query(
          `INSERT INTO sessions (id, owner_id, status, admission_state, checkpoint_revision, repository_mode, ${SESSION_PIN_SQL_COLUMNS})
           VALUES ($1, 'owner-cli', 'stopped', 'closed', $2, 'none', ${sessionPinSqlValues()})`,
          [row.sessionId, row.revision],
        );
        await pg.query(
          `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256, manifest_version, versions_held)
           VALUES ($1, $2, $3, $4, $5, true)`,
          [
            row.sessionId,
            row.revision,
            row.manifestRef,
            row.manifestSha256,
            row.manifestVersion,
          ],
        );
        return row.sessionId;
      };
      goesOn = await withOutput(profileSha256);
      // Sealed under a profile the image does not compute.
      cannot = await withOutput(undefined);
      for (const { key, version } of await objects.listVersions("")) {
        await objects.hold?.(key, version);
      }
    }, 120_000);

    afterAll(() => pg?.close());

    describe.each(["before the migrations", "after them"])("%s", (stage) => {
      beforeAll(async () => {
        if (stage === "after them")
          await migrate(drizzle(pg), { migrationsFolder: MIGRATIONS_FOLDER });
      }, 120_000);

      test("the upgrade gate passes a session with output files and still stops one the image cannot resume", async () => {
        const run = await runCli(
          ["plans", "--image", IMAGE],
          { pg, objects },
          { docker: true },
        );
        expect(
          run.stdout.filter((line) => line.startsWith(`PASS ${goesOn}@0 plan`)),
        ).toHaveLength(1);
        expect(run.stdout.filter((line) => line.startsWith("FAIL"))).toEqual([
          expect.stringContaining(
            `${cannot}@0 plan: incompatible with the target image`,
          ),
        ]);
        expect(run.exitCode).toBe(5);
      });

      test("the check before a Helm upgrade reads the sessions and the saved settings", async () => {
        const db = drizzle(pg, { schema });
        expect(
          (await listUpgradeSessions(db)).map(({ sessionId }) => sessionId),
        ).toEqual([goesOn, cannot].sort());
        expect(await listUnreleasedLaunchImages(db)).toEqual([]);
        expect(await listSlotHoldingWorkerSessions(db)).toEqual([]);
        expect(await savedInstallationConfig(db)).toBeObject();
      });
    });
  });

  test("output expiries that are there and cannot be read stop the upgrade gate", async () => {
    await withDir(async (dir) => {
      const w = await scenario(dir, null);
      try {
        expect((await runCli(["repin", dir], w)).exitCode).toBe(0);
        await w.pg.exec(
          "ALTER TABLE checkpoint_output_expiries RENAME COLUMN object_key TO other_key",
        );
        const run = await runCli(["plans", "--image", IMAGE], w, {
          docker: true,
        });
        expect(run.exitCode).toBe(1);
        expect(run.stdout.join("\n")).not.toContain(`PASS ${w.live}`);
      } finally {
        await w.pg.close();
      }
    });
  });
});
