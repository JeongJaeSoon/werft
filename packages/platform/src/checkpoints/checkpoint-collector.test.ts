import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import type { CheckpointRef } from "@werft-ai/contracts";
import {
  type CheckpointCodec,
  type CheckpointManifest,
  ignoredPathsKey,
  type ObjectRef,
  type RuntimeFingerprint,
  TRANSCRIPT_ARCHIVE_DIRECTORY,
  transcriptArchiveListKey,
} from "@werft-ai/runtime-core";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import {
  createGitBundle,
  createGitBundleChain,
} from "@werft-ai/testkit/git-bundle";
import { DELETION_RECORDS_PREFIX } from "../ports/deletion-records.ts";
import { AUDIT_LOG_PREFIX } from "../sessions/audit-export.ts";
import {
  type CommitCheckpointInput,
  type CommitCheckpointResult,
  finalizeCheckpoint,
  structuralBundleVerifier,
} from "../testing/checkpoints.ts";
import {
  createCheckpointCollector,
  SESSION_ARCHIVE_PREFIX,
} from "./checkpoint-collector.ts";
import {
  createCheckpointService,
  manifestRefFor,
  sessionObjectPrefix,
} from "./checkpoint-service.ts";
import type { CheckpointCollectionStore } from "./ports/checkpoint-collection.ts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointFence,
  type CheckpointPointer,
  type CheckpointStore,
} from "./ports/checkpoint-store.ts";

/**
 * garbage collection releases and deletes what no restore can reach
 * and no finalize can still commit — and nothing else, whatever order it
 * runs in against a finalize.
 */

const sessionId = "55555555-5555-4555-8555-555555555555";
const prefix = sessionObjectPrefix(sessionId);
const runtime: RuntimeFingerprint = {
  cliVersion: "2.1.270",
  engine: "claude",
  profileSha256: "a".repeat(64),
  sdkVersion: "0.3.270",
};
const codec: CheckpointCodec = {
  engine: runtime.engine,
  encode(manifest) {
    const bytes = encode(`${JSON.stringify(manifest)}\n`);
    return { bytes, sha256: sha256(bytes) };
  },
  decode(bytes) {
    return JSON.parse(new TextDecoder().decode(bytes)) as CheckpointManifest;
  },
  validateCompatibility() {
    return { status: "compatible" };
  },
};
const workspaceBundle = await createGitBundle();

function fenceOf(attemptId: string, generation = 1): CheckpointFence {
  return {
    attemptId,
    authRevision: 1,
    executionGeneration: generation,
    leaseEpoch: 1,
    sessionId,
  };
}

/**
 * The session row, its checkpoint rows and its attempts, judged the way the
 * database judges them: a commit needs a live attempt and the next revision.
 */
function memorySession() {
  let pointer: CheckpointPointer | null = null;
  const rows: CheckpointPointer[] = [];
  const fenced = new Set<string>();
  const collected = new Set<number>();
  const purged = new Set<number>();
  const state = {
    fallback: null as { attemptId: string; revision: number } | null,
    /** Revisions open push requests pinned. */
    pinned: [] as number[],
    /** `sessions.execution_generation`. */
    generation: 1,
    /** Revisions marked as retired by a context given up. */
    retired: [] as number[],
    /** `sessions.context_reset_checkpoint_revision`. */
    retiredThrough: null as number | null,
    /** Runs once, right after the next pointer, fence or retired read. */
    betweenReads: undefined as (() => Promise<void>) | undefined,
    pointerReads: 0,
    /** Pointer reads left to fail, as a dropped database connection does. */
    failPointerReads: 0,
    /** What the store would judge of the session after a collection. */
    settleable: false,
    settled: false,
    /** Output keys past their end: true once marked as deleted. */
    ended: new Map<string, boolean>(),
    purgedOutputs: [] as string[],
  };
  const afterRead = async () => {
    const between = state.betweenReads;
    if (between !== undefined) {
      state.betweenReads = undefined;
      await between();
    }
  };
  const store: CheckpointStore & CheckpointCollectionStore = {
    async readPointer() {
      state.pointerReads += 1;
      if (state.failPointerReads > 0) {
        state.failPointerReads -= 1;
        throw new Error("connection terminated");
      }
      const found = pointer;
      await afterRead();
      return found;
    },
    async readCollectionFences() {
      const found = {
        executionGeneration: state.generation,
        fallbackRevision: state.fallback?.revision ?? null,
        fencedAttemptIds: new Set(fenced),
      };
      await afterRead();
      return found;
    },
    async readForkPinnedRevisions() {
      return [...state.pinned];
    },
    async readRetiredRevisions() {
      const found = state.retired.filter(
        (revision) => !collected.has(revision),
      );
      await afterRead();
      return found;
    },
    async listPinnedCommits() {
      return [];
    },
    async listCheckpoints(_session, { belowRevision, limit }) {
      return rows
        .filter((row) => row.revision < belowRevision)
        .sort((left, right) => right.revision - left.revision)
        .slice(0, limit);
    },
    async markCollected(_session, { keep, throughRevision }) {
      let marked = 0;
      for (const row of rows) {
        if (row.revision > throughRevision || keep.includes(row.revision)) {
          continue;
        }
        if (!collected.has(row.revision)) marked += 1;
        collected.add(row.revision);
      }
      return marked;
    },
    async markPurged(_session, { keep, throughRevision }) {
      for (const revision of collected) {
        if (revision <= throughRevision && !keep.includes(revision)) {
          purged.add(revision);
        }
      }
    },
    async endedOutputs() {
      return new Map(state.ended);
    },
    async endOutputs(_session, { dryRun }) {
      if (!dryRun) {
        for (const key of state.ended.keys()) state.ended.set(key, true);
      }
      return new Set(state.ended.keys());
    },
    async outputsPurged(_session, keys) {
      state.purgedOutputs.push(...keys);
    },
    async listSessionIds({ after }) {
      return after === null && !state.settled ? [sessionId] : [];
    },
    async settleCollection() {
      state.settled ||= state.settleable;
      return state.settled;
    },
  };
  async function commit(
    input: CommitCheckpointInput,
  ): Promise<CommitCheckpointResult> {
    if (fenced.has(input.fence.attemptId)) return { outcome: "stale_epoch" };
    const next = (pointer?.revision ?? -1) + 1;
    if (input.checkpoint.revision !== next) {
      return {
        outcome: "conflict",
        currentRevision: pointer?.revision ?? null,
      };
    }
    const base =
      state.fallback?.attemptId === input.fence.attemptId
        ? state.fallback.revision
        : (pointer?.revision ?? null);
    pointer = {
      committedAt: input.now,
      manifestRef: input.checkpoint.manifest_ref,
      manifestSha256: input.checkpoint.manifest_sha256,
      manifestVersion: input.checkpoint.manifest_version ?? null,
      // As `parentRevisionOf`: nothing is built on a context given up.
      parentRevision:
        base !== null &&
        state.retiredThrough !== null &&
        base <= state.retiredThrough
          ? CHECKPOINT_ROOT_PARENT
          : base,
      revision: next,
      turnId: null,
      versionsHeld: input.versionsHeld === true,
    };
    state.fallback = null;
    rows.push(pointer);
    return { outcome: "committed", revision: next };
  }
  /** A start_fresh or a restart applied, as `retireContext` writes it. */
  function giveUpContext() {
    if (pointer === null) return;
    state.retired.push(pointer.revision);
    if (state.fallback !== null) state.retired.push(state.fallback.revision);
    state.retiredThrough = pointer.revision;
    state.fallback = null;
  }
  return {
    collected,
    purged,
    commit,
    giveUpContext,
    fence: (attemptId: string) => fenced.add(attemptId),
    pointer: () => pointer,
    state,
    store,
  };
}

let objects: MemoryCheckpointObjectStore;
let session: ReturnType<typeof memorySession>;

beforeEach(() => {
  objects = createMemoryCheckpointObjectStore({ versioned: true });
  session = memorySession();
});

function service(options: { unversioned?: boolean } = {}) {
  return createCheckpointService({
    codecs: { [runtime.engine]: codec },
    objects,
    store: session.store,
    workspaceBundles: structuralBundleVerifier,
    ...(options.unversioned ? { objectProtection: "unversioned" } : {}),
  });
}

function collector(
  options: {
    maxRestoreFallbacks?: number;
    unversioned?: boolean;
  } & Pick<
    Parameters<typeof createCheckpointCollector>[0],
    "files" | "handed" | "uploads"
  > = {},
) {
  const { files, handed, uploads } = options;
  return createCheckpointCollector({
    ...(files && { files }),
    ...(handed && { handed }),
    ...(uploads && { uploads }),
    codecs: { [runtime.engine]: codec },
    collector: objects,
    objectProtection: options.unversioned ? "unversioned" : "locked",
    objects,
    store: session.store,
    ...(options.maxRestoreFallbacks === undefined
      ? {}
      : { maxRestoreFallbacks: options.maxRestoreFallbacks }),
  });
}

async function upload(key: string, bytes: Uint8Array): Promise<ObjectRef> {
  const result = await objects.putImmutable(key, bytes);
  if (result.outcome === "conflict" || result.version === undefined) {
    throw new Error(`upload of ${key} did not land with a version`);
  }
  return {
    bytes: bytes.byteLength,
    key,
    sha256: sha256(bytes),
    version: result.version,
  };
}

let publishes = 0;

/** What a worker's publish leaves: bundle, untracked file and manifest. */
async function publish(
  revision: number,
  attemptId: string,
  parts: readonly ObjectRef[],
  edit: (manifest: CheckpointManifest) => CheckpointManifest = (m) => m,
) {
  publishes += 1;
  const manifestRef = manifestRefFor(
    sessionId,
    revision,
    attemptId,
    publishes.toString(16).padStart(32, "0"),
  );
  const directory = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
  const bundle = await upload(
    `${directory}workspace.bundle`,
    workspaceBundle.bytes,
  );
  const notes = await upload(
    `${directory}untracked/notes`,
    encode(`notes ${revision}\n`),
  );
  const manifest = edit({
    createdAt: "2026-09-24T00:00:00.000Z",
    cwd: "/workspace",
    engine: runtime.engine,
    resume: `engine-session-${revision}`,
    revision,
    runtime,
    sessionId,
    transcripts: {
      root: { entryCount: parts.length, parts, sha256: "c".repeat(64) },
      subagents: {},
    },
    version: 2,
    workspace: {
      bundle,
      gitCommit: workspaceBundle.commit,
      untracked: [{ ...notes, path: "notes.md" }],
    },
  });
  const encoded = codec.encode(manifest);
  const stored = await upload(manifestRef, encoded.bytes);
  return {
    checkpoint: {
      manifest_ref: manifestRef,
      manifest_sha256: encoded.sha256,
      manifest_version: stored.version as string,
      revision,
    },
    manifest,
    versions: [
      { key: manifestRef, version: stored.version as string },
      ...[bundle, notes].map(({ key, version }) => ({
        key,
        version: version as string,
      })),
    ],
  };
}

async function commit(
  revision: number,
  attemptId: string,
  parts: readonly ObjectRef[],
  checkpoints = service(),
  generation = 1,
  edit?: (manifest: CheckpointManifest) => CheckpointManifest,
) {
  const published = await publish(revision, attemptId, parts, edit);
  const result = await finalizeCheckpoint(checkpoints, session.commit, {
    checkpoint: published.checkpoint,
    fence: fenceOf(attemptId, generation),
    now: new Date("2026-09-24T00:00:00.000Z"),
    sessionId,
    turnId: null,
  });
  expect(result).toEqual({ outcome: "committed", revision });
  return published;
}

async function present(entry: { key: string; version: string }) {
  return (await objects.head(entry.key, entry.version)) !== undefined;
}

async function transcriptPart(
  index: number,
  generation = 1,
): Promise<ObjectRef> {
  return upload(
    `${prefix}transcripts/generation-${String(generation).padStart(10, "0")}/part-${index}.jsonl`,
    encode(`{"type":"user","uuid":"g${generation}-u${index}"}\n`),
  );
}

/** A second version under a part's key, as a rewrite by hand leaves. */
async function rewrite(
  ref: ObjectRef,
): Promise<{ key: string; version: string }> {
  await objects.overwrite(
    ref.key,
    encode('{"type":"user","uuid":"rewritten"}\n'),
  );
  const head = await objects.head(ref.key);
  return { key: ref.key, version: head?.version as string };
}

function versionOf(ref: ObjectRef): { key: string; version: string } {
  return { key: ref.key, version: ref.version as string };
}

/** The directory the next `publish` writes to. */
function nextDirectory(revision: number): string {
  const ref = manifestRefFor(
    sessionId,
    revision,
    "attempt-a",
    (publishes + 1).toString(16).padStart(32, "0"),
  );
  return ref.slice(0, ref.lastIndexOf("/") + 1);
}

describe("superseded revisions", () => {
  test("the row the pointer names is never marked collected, however often collection runs", async () => {
    const part = await transcriptPart(0);
    for (let revision = 0; revision < 6; revision += 1) {
      await commit(revision, "attempt-a", [part]);
    }

    await collector().collectSession(sessionId, { dryRun: false });
    await collector().collectSession(sessionId, { dryRun: false });

    expect(session.pointer()?.revision).toBe(5);
    expect([...session.collected].sort()).toEqual([0, 1]);
  });

  test("go once they fall out of the fallback window; the transcript parts the pointer shares stay", async () => {
    const first = await transcriptPart(0);
    const second = await transcriptPart(1);
    const revision0 = await commit(0, "attempt-a", [first]);
    const revision1 = await commit(1, "attempt-a", [first, second]);
    const revision2 = await commit(2, "attempt-a", [first, second]);

    expect(
      await collector({ maxRestoreFallbacks: 1 }).collectSession(sessionId, {
        dryRun: false,
      }),
    ).toEqual({ status: "collected", kept: 8, purged: 3 });

    for (const entry of revision0.versions)
      expect(await present(entry)).toBe(false);
    for (const entry of [...revision1.versions, ...revision2.versions]) {
      expect(await present(entry)).toBe(true);
    }
    expect(await present(first as { key: string; version: string })).toBe(true);
    expect([...session.collected]).toEqual([0]);

    const plan = await service().getRestorePlan({ runtime, sessionId });
    expect(plan.status).toBe("ready");
  });

  test("the list of paths kept out of a checkpoint goes with its revision, and stays with a kept one", async () => {
    const part = await transcriptPart(0);
    const lists = [];
    for (let revision = 0; revision < 3; revision += 1) {
      const { checkpoint } = await commit(revision, "attempt-a", [part]);
      lists.push(
        await upload(
          ignoredPathsKey(checkpoint.manifest_ref),
          encode('{"count":1,"paths":["dist/"]}'),
        ),
      );
    }

    await collector({ maxRestoreFallbacks: 1 }).collectSession(sessionId, {
      dryRun: false,
    });

    const kept = await Promise.all(
      lists.map(async (list) => present(versionOf(list))),
    );
    expect(kept).toEqual([false, true, true]);
  });

  test("the default window keeps the pointer and three revisions below it", async () => {
    const part = await transcriptPart(0);
    const published = [];
    for (let revision = 0; revision < 5; revision += 1) {
      published.push(await commit(revision, "attempt-a", [part]));
    }

    await collector().collectSession(sessionId, { dryRun: false });

    const kept = await Promise.all(
      published.map(async (revision) => present(revision.versions[0] as never)),
    );
    expect(kept).toEqual([false, true, true, true, true]);
  });

  test("lifts no hold the pointer or its fallback window names: those versions never reach purge", async () => {
    const parts: ObjectRef[] = [];
    const published = [];
    for (let revision = 0; revision < 8; revision += 1) {
      parts.push(await transcriptPart(revision));
      published.push(await commit(revision, "attempt-a", [...parts]));
    }
    // A later generation runs the session, so generation 1's parts are
    // collectible unless something keeps them; one nothing names must go.
    const orphan = await transcriptPart(99);
    session.state.generation = 2;
    const purged: string[] = [];
    const spying = createCheckpointCollector({
      codecs: { [runtime.engine]: codec },
      collector: {
        listVersions: (prefix) => objects.listVersions(prefix),
        purge: async (entry) => {
          purged.push(`${entry.key}@${entry.version}`);
          await objects.purge(entry);
        },
      },
      objectProtection: "locked",
      objects,
      store: session.store,
    });

    await spying.collectSession(sessionId, { dryRun: false });

    // The pointer (7) and the default window of three below it: every
    // version their manifests name, and the manifests themselves.
    const named = published
      .slice(4)
      .flatMap((revision) => [
        ...revision.versions,
        ...revision.manifest.transcripts.root.parts.map(versionOf),
      ]);
    expect(purged).toContain(`${orphan.key}@${orphan.version}`);
    for (const entry of named) {
      expect(purged).not.toContain(`${entry.key}@${entry.version}`);
      expect(await objects.head(entry.key, entry.version)).toMatchObject({
        held: true,
      });
    }
  });

  test("the fallback base a session was restored from stays, even outside the window", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    await commit(1, "attempt-a", [part]);
    await commit(2, "attempt-a", [part]);
    session.state.fallback = { attemptId: "attempt-b", revision: 0 };

    await collector({ maxRestoreFallbacks: 1 }).collectSession(sessionId, {
      dryRun: false,
    });

    for (const entry of revision0.versions)
      expect(await present(entry)).toBe(true);
  });

  test("a revision an open push request pinned stays, even outside the window", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    const revision1 = await commit(1, "attempt-a", [part]);
    await commit(2, "attempt-a", [part]);
    await commit(3, "attempt-a", [part]);
    session.state.pinned = [0];

    await collector({ maxRestoreFallbacks: 1 }).collectSession(sessionId, {
      dryRun: false,
    });

    for (const entry of revision0.versions)
      expect(await present(entry)).toBe(true);
    for (const entry of revision1.versions)
      expect(await present(entry)).toBe(false);
    expect([...session.collected]).toEqual([1]);
  });

  test("so does the chain below that base, which the next commit built on it restores from", async () => {
    const part = await transcriptPart(0);
    const published = [];
    for (let revision = 0; revision < 6; revision += 1) {
      published.push(await commit(revision, "attempt-a", [part]));
    }
    // Revision 5 was damaged; attempt-b restored revision 2 instead.
    session.state.fallback = { attemptId: "attempt-b", revision: 2 };

    await collector({ maxRestoreFallbacks: 2 }).collectSession(sessionId, {
      dryRun: false,
    });
    await commit(6, "attempt-b", [part]);

    // Revision 6 is built on 2, so its window is 6, 2 and 1.
    expect(session.pointer()?.parentRevision).toBe(2);
    for (const revision of [1, 2]) {
      for (const entry of published[revision]?.versions ?? []) {
        expect(await present(entry)).toBe(true);
      }
    }
    expect([...session.collected]).toEqual([]);
  });

  test("a revision is marked purged only by a pass whose deletes all succeeded", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    await commit(1, "attempt-a", [part]);
    const failing = createCheckpointCollector({
      codecs: { [runtime.engine]: codec },
      collector: {
        listVersions: (prefix) => objects.listVersions(prefix),
        purge: async () => {
          throw new Error("AccessDenied");
        },
      },
      maxRestoreFallbacks: 0,
      objectProtection: "locked",
      objects,
      store: session.store,
    });

    await expect(
      failing.collectSession(sessionId, { dryRun: false }),
    ).rejects.toThrow("AccessDenied");
    expect([...session.collected]).toEqual([0]);
    expect(session.purged.size).toBe(0);

    // The next pass lists the directory again; once it deletes it all, the
    // revision an earlier pass collected is marked too.
    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });
    for (const entry of revision0.versions)
      expect(await present(entry)).toBe(false);
    expect([...session.purged]).toEqual([0]);
  });

  test("a dry run deletes and marks nothing", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    await commit(1, "attempt-a", [part]);

    expect(
      await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
        dryRun: true,
      }),
    ).toMatchObject({ status: "collected", purged: 3 });
    for (const entry of revision0.versions)
      expect(await present(entry)).toBe(true);
    expect(session.collected.size).toBe(0);
    expect(session.purged.size).toBe(0);
  });

  test.each(["attachments", "message-files"])(
    "a stored file in %s goes once no message of the session has it, and the others stay",
    async (directory) => {
      const at = (name: string) => `${prefix}${directory}/${name}`;
      const put = async (name: string) => {
        const { key, version } = await upload(at(name), encode(name));
        return { key, version: version as string };
      };
      const kept = await put("F1.png");
      const gone = await put("F2.pdf");
      // An id that only begins like a kept one's.
      const alike = await put("F11.txt");
      const files = { kept: async () => new Set(["F1"]) };

      await collector({ files }).collectSession(sessionId, { dryRun: true });
      expect(await present(gone)).toBe(true);
      await collector({ files }).collectSession(sessionId, { dryRun: false });
      expect(await present(kept)).toBe(true);
      expect(await present(gone)).toBe(false);
      expect(await present(alike)).toBe(false);
    },
  );

  test("a file the agent handed over stays as it was then, when its revision goes", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    const [manifest, , notes] = revision0.versions;
    if (!manifest || !notes) throw new Error("no notes in the revision");
    await commit(1, "attempt-a", [part]);
    const handed = { objects: async () => [notes] };
    await collector({ handed, maxRestoreFallbacks: 0 }).collectSession(
      sessionId,
      { dryRun: false },
    );
    expect(await present(manifest)).toBe(false);
    expect(await present(notes)).toBe(true);
  });

  test("a retained manifest that cannot be read leaves the whole session alone", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    const revision1 = await commit(1, "attempt-a", [part]);
    const manifest = revision1.versions[0] as { key: string; version: string };
    objects.releaseHold(manifest.key, manifest.version);
    objects.purgeVersion(manifest.key, manifest.version);

    expect(
      await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
        dryRun: false,
      }),
    ).toMatchObject({
      status: "skipped",
      reason: expect.stringMatching(/missing/),
    });
    for (const entry of revision0.versions)
      expect(await present(entry)).toBe(true);
  });
});

describe("uploads", () => {
  /** One still the only copy of its file, one not, and the rows' own drop. */
  async function uploads() {
    const put = async (id: string) =>
      versionOf(await upload(`uploads/workspace/${id}`, encode(id)));
    const drops: boolean[] = [];
    return {
      waits: await put("waits"),
      gone: await put("gone"),
      drops,
      store: {
        dropUnheld: async ({ dryRun }: { dryRun: boolean }) => {
          drops.push(dryRun);
          return 0;
        },
        waiting: async (ids: readonly string[]) =>
          new Set(ids.filter((id) => id === "waits")),
      },
    };
  }

  test("go but for those that are the only copy, and a dry run only counts them", async () => {
    const { waits, gone, drops, store } = await uploads();
    const { purgeUploads } = collector({ uploads: store });
    expect(await purgeUploads({ dryRun: true })).toBe(1);
    expect(await present(gone)).toBe(true);
    expect(await purgeUploads({ dryRun: false })).toBe(1);
    expect(await present(gone)).toBe(false);
    expect(await present(waits)).toBe(true);
    expect(drops).toEqual([true, false]);
  });

  test("are left alone, rows and all, where objects are not versioned", async () => {
    const { gone, drops, store } = await uploads();
    const unversioned = collector({ uploads: store, unversioned: true });
    expect(await unversioned.purgeUploads({ dryRun: false })).toBe(0);
    expect(await present(gone)).toBe(true);
    expect(drops).toEqual([]);
  });

  test("one that came after the list was read stays, though no row named it then", async () => {
    const { store } = await uploads();
    let late: { key: string; version: string } | undefined;
    const { purgeUploads } = collector({
      uploads: {
        ...store,
        async dropUnheld() {
          late = versionOf(await upload("uploads/workspace/late", encode("l")));
          return 0;
        },
      },
    });
    await purgeUploads({ dryRun: false });
    expect(late && (await present(late))).toBe(true);
  });
});

describe("finalize's reads", () => {
  test("hash a checkpoint's large objects one at a time, not all at once", async () => {
    const big = new Uint8Array(40 * 1024 * 1024);
    const directory = nextDirectory(0);
    const files: (ObjectRef & { path: string })[] = [];
    for (const name of ["a", "b", "c"]) {
      big[0] = name.charCodeAt(0);
      files.push({
        ...(await upload(`${directory}untracked/${name}`, big)),
        path: `${name}.bin`,
      });
    }
    const stream = objects.stream.bind(objects);
    let open = 0;
    let most = 0;
    objects.stream = async (key, version) => {
      const body = await stream(key, version);
      if (body === undefined || !files.some((file) => file.key === key)) {
        return body;
      }
      open += 1;
      most = Math.max(most, open);
      return (async function* () {
        try {
          yield* body;
        } finally {
          open -= 1;
        }
      })();
    };
    const published = await publish(0, "attempt-a", [], (manifest) => ({
      ...manifest,
      workspace: {
        ...manifest.workspace,
        untracked: [...manifest.workspace.untracked, ...files],
      },
    }));

    const result = await finalizeCheckpoint(service(), session.commit, {
      checkpoint: published.checkpoint,
      fence: fenceOf("attempt-a"),
      now: new Date("2026-09-24T00:00:00.000Z"),
      sessionId,
      turnId: null,
    });

    expect(result).toEqual({ outcome: "committed", revision: 0 });
    expect(most).toBe(1);
  });
});

describe("a bundle chain", () => {
  test("a base bundle stays while a kept checkpoint builds on it, though its own revision goes", async () => {
    const chain = await createGitBundleChain();
    const part = await transcriptPart(0);
    const finalize = async (checkpoint: CheckpointRef) =>
      finalizeCheckpoint(service(), session.commit, {
        checkpoint,
        fence: fenceOf("attempt-a"),
        now: new Date("2026-09-24T00:00:00.000Z"),
        sessionId,
        turnId: null,
      });
    const base = await upload(
      `${nextDirectory(0)}chain.bundle`,
      chain.base.bytes,
    );
    const first = await publish(0, "attempt-a", [part], (manifest) => ({
      ...manifest,
      workspace: {
        ...manifest.workspace,
        bundle: base,
        gitCommit: chain.base.commit,
      },
    }));
    expect(await finalize(first.checkpoint)).toEqual({
      outcome: "committed",
      revision: 0,
    });
    const tip = await upload(
      `${nextDirectory(1)}chain.bundle`,
      chain.tip.bytes,
    );
    const second = await publish(1, "attempt-a", [part], (manifest) => ({
      ...manifest,
      workspace: {
        ...manifest.workspace,
        baseBundles: [base],
        bundle: tip,
        gitCommit: chain.tip.commit,
      },
    }));
    expect(await finalize(second.checkpoint)).toEqual({
      outcome: "committed",
      revision: 1,
    });

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(
      await present(first.versions[0] as { key: string; version: string }),
    ).toBe(false);
    expect(await present(versionOf(base))).toBe(true);
    expect(await present(versionOf(tip))).toBe(true);
    const plan = await service().getRestorePlan({ runtime, sessionId });
    expect(plan.status).toBe("ready");
  });
});

describe("a session paused long after its last commit", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("a year on, collection keeps what it kept the day after: both windows and the base bundle every kept checkpoint builds on", async () => {
    const chain = await createGitBundleChain();
    const part = await transcriptPart(0);
    const base = await upload(
      `${nextDirectory(0)}chain.bundle`,
      chain.base.bytes,
    );
    const published = [];
    // Each revision's bundle is one more link on the chain before it, so the
    // pointer's chain reaches back to revision 0's base.
    const links: ObjectRef[] = [];
    for (let revision = 0; revision < 10; revision += 1) {
      const bundle =
        revision === 0
          ? base
          : await upload(
              `${nextDirectory(revision)}chain.bundle`,
              chain.tip.bytes,
            );
      const baseBundles = [...links];
      const next = await publish(revision, "attempt-a", [part], (manifest) => ({
        ...manifest,
        workspace: {
          ...manifest.workspace,
          ...(revision === 0 ? {} : { baseBundles }),
          bundle,
          gitCommit: revision === 0 ? chain.base.commit : chain.tip.commit,
        },
      }));
      links.push(bundle);
      expect(
        await finalizeCheckpoint(service(), session.commit, {
          checkpoint: next.checkpoint,
          fence: fenceOf("attempt-a"),
          now: new Date("2026-09-24T00:00:00.000Z"),
          sessionId,
          turnId: null,
        }),
      ).toEqual({ outcome: "committed", revision });
      published.push({ bundle, ...next });
    }
    // Revision 9 was damaged; attempt-b restored revision 4 instead.
    session.state.fallback = { attemptId: "attempt-b", revision: 4 };

    setSystemTime(new Date("2026-09-25T00:00:00.000Z"));
    const dayAfter = await collector().collectSession(sessionId, {
      dryRun: true,
    });
    setSystemTime(new Date("2027-10-31T00:00:00.000Z"));
    expect(
      await collector().collectSession(sessionId, { dryRun: false }),
    ).toEqual(dayAfter);

    // The default window: 9 down to 6 below the pointer, 4 down to 1 below
    // the fallback base. Revisions 0 and 5 are in neither, yet their bundles
    // are links of the pointer's chain.
    const kept = await Promise.all(
      published.map(async (revision) =>
        present(revision.versions[0] as { key: string; version: string }),
      ),
    );
    expect(kept).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
      true,
      true,
      true,
      true,
    ]);
    for (const { bundle } of published) {
      expect(await present(versionOf(bundle))).toBe(true);
    }
    expect([...session.collected].sort()).toEqual([0, 5]);
    const plan = await service().getRestorePlan({ runtime, sessionId });
    expect(plan.status).toBe("ready");
  });
});

describe("against a finalize in flight", () => {
  test("a collection between the finalize's holds and its CAS leaves the checkpoint it commits whole", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    const checkpoints = service();
    const next = await publish(1, "attempt-a", [part]);

    const verdict = await checkpoints.verifyAttemptManifest({
      checkpoint: next.checkpoint,
      fence: fenceOf("attempt-a"),
    });
    expect(verdict).toMatchObject({ status: "verified", versionsHeld: true });
    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });
    expect(
      await session.commit({
        checkpoint: next.checkpoint,
        fence: fenceOf("attempt-a"),
        now: new Date(),
        sessionId,
        turnId: null,
        versionsHeld: true,
      }),
    ).toEqual({ outcome: "committed", revision: 1 });

    const plan = await checkpoints.getRestorePlan({ runtime, sessionId });
    if (plan.status !== "ready") throw new Error(JSON.stringify(plan));
    const planned = [
      { key: plan.plan.manifestRef, version: plan.plan.manifestVersion },
      ...plan.plan.artifacts.flatMap((artifact) => artifact.objects),
    ];
    for (const { key, version } of planned) {
      expect(await objects.head(key, version)).toMatchObject({ held: true });
    }
  });

  test("an attempt that commits and loses its fence between GC's two reads keeps its commit", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    const next = await publish(1, "attempt-a", [part]);
    const checkpoints = service();
    session.state.betweenReads = async () => {
      await finalizeCheckpoint(checkpoints, session.commit, {
        checkpoint: next.checkpoint,
        fence: fenceOf("attempt-a"),
        now: new Date(),
        sessionId,
        turnId: null,
      });
      session.fence("attempt-a");
    };

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(session.pointer()?.revision).toBe(1);
    for (const entry of next.versions) expect(await present(entry)).toBe(true);
  });

  test("a live checkpoint keeps the exact untracked version it reuses from the collected revision before it", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    const inherited = revision0.manifest.workspace.untracked[0];
    if (inherited === undefined) throw new Error("untracked file missing");
    const revision1 = await publish(1, "attempt-a", [part], (manifest) => ({
      ...manifest,
      workspace: {
        ...manifest.workspace,
        untracked: [inherited],
      },
    }));

    expect(
      await service().verifyAttemptManifest({
        checkpoint: revision1.checkpoint,
        fence: fenceOf("attempt-a"),
      }),
    ).toMatchObject({ status: "verified", versionsHeld: true });
    expect(
      await finalizeCheckpoint(service(), session.commit, {
        checkpoint: revision1.checkpoint,
        fence: fenceOf("attempt-a"),
        now: new Date(),
        sessionId,
        turnId: null,
      }),
    ).toEqual({ outcome: "committed", revision: 1 });

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(
      await present({
        key: inherited.key,
        version: inherited.version as string,
      }),
    ).toBe(true);
    expect(
      await present(revision0.versions[0] as { key: string; version: string }),
    ).toBe(false);
  });

  // Uploaded into the directory the next `publish` writes its manifest to.
  const output = async (revision: number, body: string, path: string) => {
    const manifestRef = manifestRefFor(
      sessionId,
      revision,
      "attempt-a",
      (publishes + 1).toString(16).padStart(32, "0"),
    );
    const bytes = encode(body);
    return {
      ...(await upload(
        `${manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1)}outputs/${sha256(bytes)}`,
        bytes,
      )),
      path,
    };
  };
  const finalizeAs = async (published: Awaited<ReturnType<typeof publish>>) =>
    expect(
      await finalizeCheckpoint(service(), session.commit, {
        checkpoint: published.checkpoint,
        fence: fenceOf("attempt-a"),
        now: new Date(),
        sessionId,
        turnId: null,
      }),
    ).toMatchObject({ outcome: "committed" });

  test("an output past its end goes, whatever kept checkpoint names it, and the session restores, lists and saves without it", async () => {
    const part = await transcriptPart(0);
    const report = await output(0, "# report\n", "out/report.md");
    const chart = await output(0, "chart\n", "out/chart.csv");
    const published = await publish(0, "attempt-a", [part], (manifest) => ({
      ...manifest,
      outputs: [report, chart],
    }));
    await finalizeAs(published);
    const collect = (dryRun: boolean) =>
      collector().collectSession(sessionId, { dryRun });

    const listing = createCheckpointService({
      codecs: { [runtime.engine]: codec },
      objects,
      store: session.store,
      withheld: {
        withheldFiles: async () => ({
          unnamed: [],
          message: () => null,
          turn: () => null,
          output: () => null,
        }),
      },
      workspaceBundles: structuralBundleVerifier,
    });
    const reportIsGivenToNobody = async () => {
      expect(await listing.readOutputs(sessionId)).toMatchObject({
        status: "ready",
        outputs: [
          { path: report.path, bytes: report.bytes, expired: true },
          chart,
        ],
      });
      expect(await listing.openOutput(sessionId, report.path)).toEqual({
        status: "missing",
      });
      expect(await listing.openOutput(sessionId, chart.path)).toMatchObject({
        status: "ready",
      });
    };

    expect(await collect(false)).toMatchObject({ purged: 0 });
    session.state.ended.set(report.key, false);
    await reportIsGivenToNobody();
    expect(await collect(true)).toMatchObject({ purged: 1 });
    expect(session.state.ended.get(report.key)).toBe(false);
    expect(session.state.purgedOutputs).toEqual([]);
    expect(await present(versionOf(report))).toBe(true);

    expect(await collect(false)).toMatchObject({ purged: 1 });
    expect(await present(versionOf(report))).toBe(false);
    expect(await present(versionOf(chart))).toBe(true);
    expect(await present(published.versions[0] as never)).toBe(true);
    expect(session.state.purgedOutputs).toEqual([report.key]);

    expect(
      await service().getRestorePlan({ runtime, sessionId }),
    ).toMatchObject({ status: "ready", plan: { revision: 0 } });
    await reportIsGivenToNobody();
    expect(
      await service().requestCheckpoint({
        attemptId: "attempt-a",
        preparation: { status: "ready" } as never,
        sessionId,
      }),
    ).toMatchObject({ status: "ready", endedOutputs: [report.sha256] });
  });

  /** Two checkpoints, the later with a report of its own in `out/`. */
  const withReport = async (
    edit: (
      manifest: CheckpointManifest,
      report: ObjectRef,
    ) => CheckpointManifest = (manifest) => manifest,
  ) => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    const report = await output(1, "# report\n", "out/report.md");
    const published = await publish(1, "attempt-a", [part], (manifest) =>
      edit({ ...manifest, outputs: [report] }, report),
    );
    await finalizeAs(published);
    return { part, published, report };
  };

  test.each([
    ["past its end with no deletion recorded", false],
    ["that has no end, or none any more", undefined],
    ["whose deletion is recorded", true],
  ])(
    "an output %s may be gone from the store: the session goes on from the same checkpoint, and saves",
    async (_which, ended) => {
      const { part, report } = await withReport();
      if (ended !== undefined) session.state.ended.set(report.key, ended);
      await objects.purge(versionOf(report));

      for (const checkpoints of [service(), service({ unversioned: true })]) {
        const plan = await checkpoints.getRestorePlan({ runtime, sessionId });
        expect(plan).toMatchObject({ status: "ready", plan: { revision: 1 } });
        expect(plan).not.toHaveProperty("plan.fallback");
      }
      // A worker that was not told names it again.
      await finalizeAs(
        await publish(2, "attempt-a", [part], (manifest) => ({
          ...manifest,
          outputs: [report],
        })),
      );
      expect(
        await service().getRestorePlan({ runtime, sessionId }),
      ).toMatchObject({ status: "ready", plan: { revision: 2 } });
    },
  );

  test("a file of the workspace gone from the store is damage still, one stored as an output too", async () => {
    const { report } = await withReport((manifest, { key, ...rest }) => ({
      ...manifest,
      workspace: {
        ...manifest.workspace,
        untracked: [{ ...rest, key, path: "out/report.md" }],
      },
    }));
    for (const ended of [undefined, false, true]) {
      if (ended !== undefined) session.state.ended.set(report.key, ended);
      await objects.purge(versionOf(report));
      const plan = await service().getRestorePlan({ runtime, sessionId });
      expect(plan).not.toMatchObject({ plan: { revision: 1 } });
    }
  });

  test("a save that names an output of its own it did not store is refused", async () => {
    const part = await transcriptPart(0);
    const report = await output(0, "# report\n", "out/report.md");
    const published = await publish(0, "attempt-a", [part], (manifest) => ({
      ...manifest,
      outputs: [report],
    }));
    await objects.purge(versionOf(report));
    expect(
      await service().verifyAttemptManifest({
        checkpoint: published.checkpoint,
        fence: fenceOf("attempt-a"),
      }),
    ).toMatchObject({ status: "rejected" });
  });

  test("no output of a session that is skipped is marked as deleted", async () => {
    const { published, report } = await withReport();
    session.state.ended.set(report.key, false);
    await objects.purge(published.versions[0] as never);

    expect(
      await collector().collectSession(sessionId, { dryRun: false }),
    ).toMatchObject({ status: "skipped" });
    expect(session.state.ended.get(report.key)).toBe(false);
    expect(session.state.purgedOutputs).toEqual([]);
    expect(await present(versionOf(report))).toBe(true);
  });

  test("an output is recorded as gone only once it is, and a pass cut short is made good by the next", async () => {
    const { report } = await withReport();
    session.state.ended.set(report.key, false);
    const purge = objects.purge;
    objects.purge = () => Promise.reject(new Error("store unreachable"));
    await expect(
      collector().collectSession(sessionId, { dryRun: false }),
    ).rejects.toThrow("store unreachable");
    expect(session.state.ended.get(report.key)).toBe(true);
    expect(session.state.purgedOutputs).toEqual([]);

    objects.purge = purge;
    await collector().collectSession(sessionId, { dryRun: false });
    expect(await present(versionOf(report))).toBe(false);
    expect(session.state.purgedOutputs).toEqual([report.key]);
  });

  test("a kept checkpoint keeps the outputs it names, its own and those inherited from a collected revision", async () => {
    const part = await transcriptPart(0);
    const report = await output(0, "# report\n", "out/report.md");
    const draft = await output(0, "draft\n", "out/draft.md");
    const revision0 = await publish(0, "attempt-a", [part], (manifest) => ({
      ...manifest,
      outputs: [report, draft],
    }));
    await finalizeAs(revision0);
    const chart = await output(1, "chart\n", "out/chart.csv");
    await finalizeAs(
      await publish(1, "attempt-a", [part], (manifest) => ({
        ...manifest,
        outputs: [chart, report],
      })),
    );

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(await present(versionOf(report))).toBe(true);
    expect(await present(versionOf(chart))).toBe(true);
    expect(await present(versionOf(draft))).toBe(false);
    expect(
      await present(revision0.versions[0] as { key: string; version: string }),
    ).toBe(false);
  });

  test("an untracked object shared by checkpoints under other paths stays while a kept one names it", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    const shared = revision0.manifest.workspace.untracked[0];
    if (shared === undefined) throw new Error("untracked file missing");
    const finalized = async (
      published: Awaited<ReturnType<typeof publish>>,
      revision: number,
    ) =>
      expect(
        await finalizeCheckpoint(service(), session.commit, {
          checkpoint: published.checkpoint,
          fence: fenceOf("attempt-a"),
          now: new Date(),
          sessionId,
          turnId: null,
        }),
      ).toEqual({ outcome: "committed", revision });
    // The same content under two paths, one of them executable: one object.
    await finalized(
      await publish(1, "attempt-a", [part], (manifest) => ({
        ...manifest,
        workspace: {
          ...manifest.workspace,
          untracked: [shared, { ...shared, path: "copy.sh", executable: true }],
        },
      })),
      1,
    );
    await finalized(
      await publish(2, "attempt-a", [part], (manifest) => ({
        ...manifest,
        workspace: { ...manifest.workspace, untracked: [] },
      })),
      2,
    );

    await collector({ maxRestoreFallbacks: 1 }).collectSession(sessionId, {
      dryRun: false,
    });
    // Revision 0 is collected, but revision 1 still names its object.
    expect(
      await present(revision0.versions[0] as { key: string; version: string }),
    ).toBe(false);
    expect(await present(versionOf(shared))).toBe(true);

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });
    expect(await present(versionOf(shared))).toBe(false);
  });

  test("finalize refuses a transcript part stored in a checkpoint directory", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    const bundle = revision0.versions[1] as { key: string; version: string };
    const stray = await publish(1, "attempt-a", [
      {
        bytes: workspaceBundle.bytes.byteLength,
        key: bundle.key,
        sha256: sha256(workspaceBundle.bytes),
        version: bundle.version,
      },
    ]);

    expect(
      await service().verifyAttemptManifest({
        checkpoint: stray.checkpoint,
        fence: fenceOf("attempt-a"),
      }),
    ).toMatchObject({ status: "rejected" });
  });
});

describe("orphaned attempt directories", () => {
  test("go only once their attempt has lost its fence", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    // Uploaded, held by a finalize, and never committed.
    const orphan = await publish(1, "attempt-a", [part]);
    await service().verifyAttemptManifest({
      checkpoint: orphan.checkpoint,
      fence: fenceOf("attempt-a"),
    });

    await collector().collectSession(sessionId, { dryRun: false });
    for (const entry of orphan.versions)
      expect(await present(entry)).toBe(true);

    session.fence("attempt-a");
    await collector().collectSession(sessionId, { dryRun: false });
    for (const entry of orphan.versions)
      expect(await present(entry)).toBe(false);
  });

  test("a live attempt's candidate that lost the CAS goes once the pointer passes its revision", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    const loser = await publish(1, "attempt-a", [part]);
    await commit(1, "attempt-a", [part]);

    await collector().collectSession(sessionId, { dryRun: false });

    for (const entry of loser.versions)
      expect(await present(entry)).toBe(false);
  });

  test("an approval-wait checkpoint stays while a crash may still promote it, and goes once the turn's own commit passes it", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    // Verified at registerPending, the way a turn-end candidate is at finalize.
    const waiting = await publish(1, "attempt-a", [part]);
    await service().verifyAttemptManifest({
      checkpoint: waiting.checkpoint,
      fence: fenceOf("attempt-a"),
    });

    await collector().collectSession(sessionId, { dryRun: false });
    for (const entry of waiting.versions)
      expect(await present(entry)).toBe(true);

    // The answer came, the turn ran on and committed its end.
    await commit(1, "attempt-a", [part]);
    await collector().collectSession(sessionId, { dryRun: false });
    for (const entry of waiting.versions)
      expect(await present(entry)).toBe(false);
  });

  test("an approval-wait checkpoint a crash promoted is the pointer, and stays", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    const waiting = await publish(1, "attempt-a", [part]);
    const promoted = await finalizeCheckpoint(service(), session.commit, {
      checkpoint: waiting.checkpoint,
      fence: fenceOf("attempt-a"),
      now: new Date("2026-09-24T00:00:00.000Z"),
      sessionId,
      turnId: null,
    });
    expect(promoted).toEqual({ outcome: "committed", revision: 1 });
    session.fence("attempt-a");

    await collector().collectSession(sessionId, { dryRun: false });
    for (const entry of waiting.versions)
      expect(await present(entry)).toBe(true);
  });

  test("a session with no checkpoint yet loses only fenced attempts' uploads", async () => {
    const part = await transcriptPart(0);
    const live = await publish(0, "attempt-b", [part]);
    const dead = await publish(0, "attempt-a", [part]);
    session.fence("attempt-a");

    await collector().collectSession(sessionId, { dryRun: false });

    for (const entry of live.versions) expect(await present(entry)).toBe(true);
    for (const entry of dead.versions) expect(await present(entry)).toBe(false);
    expect(await present(part as { key: string; version: string })).toBe(true);
  });
});

describe("what the pointer vouches for", () => {
  test("a pointer committed without held versions keeps every version of every key it names", async () => {
    const part = await transcriptPart(0);
    const unversioned = service({ unversioned: true });
    const revision0 = await commit(0, "attempt-a", [part], unversioned);
    expect(session.pointer()?.versionsHeld).toBe(false);
    // A second write under the manifest's key: only a key-level keep holds it.
    const rewrite = await (async () => {
      await objects.overwrite(
        revision0.checkpoint.manifest_ref,
        encode("{}\n"),
      );
      const head = await objects.head(revision0.checkpoint.manifest_ref);
      return {
        key: revision0.checkpoint.manifest_ref,
        version: head?.version as string,
      };
    })();
    session.fence("attempt-a");

    await collector().collectSession(sessionId, { dryRun: false });

    for (const entry of [...revision0.versions, rewrite]) {
      expect(await present(entry)).toBe(true);
    }
  });

  test("an unversioned deployment collects nothing", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    await commit(1, "attempt-a", [part]);

    expect(
      await collector({ maxRestoreFallbacks: 0, unversioned: true }).collect({
        batchSize: 10,
        dryRun: false,
      }),
    ).toEqual({ failed: 0, purged: 0, sessions: 1, settled: 0 });
    for (const entry of revision0.versions)
      expect(await present(entry)).toBe(true);
  });

  test("a session the store settles after a collection is left out of the next pass, and a dry run settles nothing", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    await commit(1, "attempt-a", [part]);
    session.state.settleable = true;
    const pass = (dryRun: boolean) =>
      collector({ maxRestoreFallbacks: 0 }).collect({ batchSize: 10, dryRun });

    expect(await pass(true)).toMatchObject({ sessions: 1, settled: 0 });
    expect(await pass(false)).toMatchObject({ sessions: 1, settled: 1 });
    expect(await pass(false)).toEqual({
      failed: 0,
      purged: 0,
      sessions: 0,
      settled: 0,
    });
  });

  test("a session the store does not settle is read again by every pass", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    const pass = () => collector().collect({ batchSize: 10, dryRun: false });

    expect(await pass()).toMatchObject({ sessions: 1, settled: 0 });
    expect(await pass()).toMatchObject({ sessions: 1, settled: 0 });
  });
});

describe("transcript parts", () => {
  test("a dead generation's tail and a part only an abandoned revision named go; the live generation's and inherited parts stay", async () => {
    const inherited = await transcriptPart(0);
    const abandoned = await transcriptPart(1);
    await commit(0, "attempt-a", [inherited, abandoned]);
    // Written after generation 1's last checkpoint, never committed.
    const tail = await transcriptPart(2);
    // Generation 2 restored revision 0 and carried only the first part on.
    session.state.generation = 2;
    const own = await transcriptPart(0, 2);
    const uncommitted = await transcriptPart(1, 2);
    await commit(1, "attempt-b", [inherited, own], service(), 2);

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(await present(versionOf(tail))).toBe(false);
    expect(await present(versionOf(abandoned))).toBe(false);
    expect(await present(versionOf(inherited))).toBe(true);
    expect(await present(versionOf(own))).toBe(true);
    // Not committed yet, but generation 2 may still commit it.
    expect(await present(versionOf(uncommitted))).toBe(true);
    const plan = await service().getRestorePlan({ runtime, sessionId });
    expect(plan.status).toBe("ready");
  });

  test("a part the pointer's window still names stays with its hold", async () => {
    const first = await transcriptPart(0);
    await commit(0, "attempt-a", [first]);
    await commit(1, "attempt-a", []);
    session.state.generation = 3;

    await collector({ maxRestoreFallbacks: 1 }).collectSession(sessionId, {
      dryRun: false,
    });
    expect(await objects.head(first.key, first.version)).toMatchObject({
      held: true,
    });

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });
    expect(await present(versionOf(first))).toBe(false);
  });

  test("a part of the session's own generation stays even when nothing names it", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", []);

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(await present(versionOf(part))).toBe(true);
  });

  test("a kept revision keeps the version it names; another version of that part goes", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part]);
    const other = await rewrite(part);
    session.state.generation = 2;

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(await present(versionOf(part))).toBe(true);
    expect(await present(other)).toBe(false);
  });

  test("a revision committed without held versions keeps every version of a part it names", async () => {
    const part = await transcriptPart(0);
    await commit(0, "attempt-a", [part], service({ unversioned: true }));
    const other = await rewrite(part);
    session.state.generation = 2;

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });

    expect(await present(versionOf(part))).toBe(true);
    expect(await present(other)).toBe(true);
  });

  test("a key outside the generation directories is left alone", async () => {
    const stray = await upload(
      `${prefix}transcripts/loose.jsonl`,
      encode('{"type":"user"}\n'),
    );
    session.state.generation = 2;

    await collector().collectSession(sessionId, { dryRun: false });

    expect(await present(versionOf(stray))).toBe(true);
  });
});

describe("finalize against transcript collection", () => {
  test("refuses a part of another generation the checkpoint it builds on does not name", async () => {
    const named = await transcriptPart(0);
    const unnamed = await transcriptPart(1);
    await commit(0, "attempt-a", [named]);
    session.state.generation = 2;
    const candidate = await publish(1, "attempt-b", [named, unnamed]);

    expect(
      await service().verifyAttemptManifest({
        checkpoint: candidate.checkpoint,
        fence: fenceOf("attempt-b", 2),
      }),
    ).toEqual({
      status: "rejected",
      reason: expect.stringMatching(
        /generation-0000000001\/part-1\.jsonl .*which generation 2 did not write and the checkpoint it builds on does not name/,
      ),
    });
    // Refused before anything was held.
    expect((await objects.head(unnamed.key, unnamed.version))?.held).not.toBe(
      true,
    );
  });

  test("refuses a later generation's part too", async () => {
    await commit(0, "attempt-a", [await transcriptPart(0)]);
    const later = await transcriptPart(0, 2);
    const candidate = await publish(1, "attempt-a", [later]);

    expect(
      await service().verifyAttemptManifest({
        checkpoint: candidate.checkpoint,
        fence: fenceOf("attempt-a"),
      }),
    ).toMatchObject({ status: "rejected" });
  });

  test("accepts a part only the pointer's parent names, for an attempt a fallback restored", async () => {
    const shared = await transcriptPart(0);
    const older = await transcriptPart(1);
    await commit(0, "attempt-a", [shared, older]);
    await commit(1, "attempt-a", [shared]);
    // Revision 1 was damaged; attempt-b of generation 2 restored revision 0.
    session.state.generation = 2;
    session.state.fallback = { attemptId: "attempt-b", revision: 0 };
    const own = await transcriptPart(0, 2);
    const candidate = await publish(2, "attempt-b", [shared, older, own]);

    expect(
      await service().verifyAttemptManifest({
        checkpoint: candidate.checkpoint,
        fence: fenceOf("attempt-b", 2),
      }),
    ).toMatchObject({ status: "verified", versionsHeld: true });
  });

  test("a shortened conversation commits once its beginning is archived; collection leaves the archive, and deleting the session does not", async () => {
    const going = (
      revision: number,
      parts: readonly ObjectRef[],
      generation: number,
    ) =>
      commit(
        revision,
        `attempt-${generation}`,
        parts,
        service(),
        generation,
        sameConversation,
      );
    const sameConversation = (manifest: CheckpointManifest) => ({
      ...manifest,
      resume: "engine-session",
    });
    const early = [await transcriptPart(0), await transcriptPart(1)];
    await going(0, early, 1);
    session.state.generation = 2;
    const late = await transcriptPart(0, 2);
    const unarchived = await publish(1, "attempt-2", [late], sameConversation);

    expect(
      await service().verifyAttemptManifest({
        checkpoint: unarchived.checkpoint,
        fence: fenceOf("attempt-2", 2),
      }),
    ).toEqual({
      status: "rejected",
      reason: expect.stringMatching(/which is not in the session's archive/),
    });
    const archive = `${prefix}${TRANSCRIPT_ARCHIVE_DIRECTORY}/`;
    const beginning = await upload(`${archive}part-0.jsonl`, encode("{}\n"));
    const list = await upload(
      transcriptArchiveListKey(archive, 0, "0".repeat(64)),
      encode(
        JSON.stringify({
          replacements: [late.sha256],
          transcripts: {
            "": [{ ...beginning, parts: early.map(({ sha256 }) => sha256) }],
          },
          version: 1,
        }),
      ),
    );
    for (let revision = 1; revision < 6; revision += 1) {
      await going(revision, [late], 2);
    }

    await collector({ maxRestoreFallbacks: 1 }).collectSession(sessionId, {
      dryRun: false,
    });
    for (const part of early) {
      expect(await present(versionOf(part))).toBe(false);
    }
    for (const kept of [late, beginning, list]) {
      expect(await present(versionOf(kept))).toBe(true);
    }
    await collector().purgeSession(sessionId);
    expect(await objects.listVersions(prefix)).toEqual([]);
  });

  test("a resumed attempt's finalize reads the pointer and its manifest once", async () => {
    const inherited = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [inherited]);
    session.state.generation = 2;
    const candidate = await publish(1, "attempt-b", [
      inherited,
      await transcriptPart(0, 2),
    ]);
    session.state.pointerReads = 0;
    objects.resetReads();

    expect(
      await service().verifyAttemptManifest({
        checkpoint: candidate.checkpoint,
        fence: fenceOf("attempt-b", 2),
      }),
    ).toMatchObject({ status: "verified", versionsHeld: true });
    expect(session.state.pointerReads).toBe(1);
    expect(
      objects
        .reads()
        .filter((read) => read === revision0.checkpoint.manifest_ref),
    ).toHaveLength(1);
  });

  test("a pointer read that failed once is read again for the part check, not failed again", async () => {
    const inherited = await transcriptPart(0);
    await commit(0, "attempt-a", [inherited]);
    session.state.generation = 2;
    const candidate = await publish(1, "attempt-b", [inherited]);
    session.state.pointerReads = 0;
    session.state.failPointerReads = 1;

    expect(
      await service().verifyAttemptManifest({
        checkpoint: candidate.checkpoint,
        fence: fenceOf("attempt-b", 2),
      }),
    ).toMatchObject({ status: "verified", versionsHeld: true });
    expect(session.state.pointerReads).toBe(2);
  });

  test("a candidate the CAS will refuse anyway is not held to it", async () => {
    await commit(0, "attempt-a", [await transcriptPart(0)]);
    await commit(1, "attempt-a", []);
    session.state.generation = 2;
    // Built on revision 0, which is no longer the pointer.
    const stale = await publish(1, "attempt-b", [await transcriptPart(5)]);

    const verdict = await service().verifyAttemptManifest({
      checkpoint: stale.checkpoint,
      fence: fenceOf("attempt-b", 2),
    });

    expect(verdict.status).toBe("verified");
    expect(
      await session.commit({
        checkpoint: stale.checkpoint,
        fence: fenceOf("attempt-b", 2),
        now: new Date(),
        sessionId,
        turnId: null,
        versionsHeld: true,
      }),
    ).toEqual({ outcome: "conflict", currentRevision: 1 });
  });

  test("a collection between a finalize's holds and its CAS leaves the parts it commits, inherited ones included", async () => {
    const inherited = await transcriptPart(0);
    const dropped = await transcriptPart(1);
    await commit(0, "attempt-a", [inherited, dropped]);
    session.state.generation = 2;
    const own = await transcriptPart(0, 2);
    const next = await publish(1, "attempt-b", [inherited, own]);
    const checkpoints = service();

    expect(
      await checkpoints.verifyAttemptManifest({
        checkpoint: next.checkpoint,
        fence: fenceOf("attempt-b", 2),
      }),
    ).toMatchObject({ status: "verified", versionsHeld: true });
    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });
    expect(
      await session.commit({
        checkpoint: next.checkpoint,
        fence: fenceOf("attempt-b", 2),
        now: new Date(),
        sessionId,
        turnId: null,
        versionsHeld: true,
      }),
    ).toEqual({ outcome: "committed", revision: 1 });

    const plan = await checkpoints.getRestorePlan({ runtime, sessionId });
    if (plan.status !== "ready") throw new Error(JSON.stringify(plan));
    for (const { key, version } of plan.plan.artifacts.flatMap(
      (artifact) => artifact.objects,
    )) {
      expect(await objects.head(key, version)).toMatchObject({ held: true });
    }
    // Still named by the pointer the collection read, so still there.
    expect(await present(versionOf(dropped))).toBe(true);
    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });
    expect(await present(versionOf(dropped))).toBe(false);
  });
});

describe("a session being purged", () => {
  const other = "66666666-6666-4666-8666-666666666666";
  const archivePrefix = `${SESSION_ARCHIVE_PREFIX}${sessionId}/`;

  /** Three revisions, a file no manifest names, and a held archive chunk. */
  async function filled() {
    const part = await transcriptPart(0);
    for (let revision = 0; revision < 3; revision += 1) {
      await commit(revision, "attempt-a", [part]);
    }
    await upload(`${prefix}workspace/notes.md`, encode("no manifest\n"));
    const chunk = await upload(
      `${archivePrefix}events-1-2-0011223344556677.jsonl.gz`,
      encode("archived\n"),
    );
    await objects.hold?.(chunk.key, chunk.version as string);
    return (await objects.listVersions(prefix)).length;
  }

  test("loses every object under its prefix and its archived events, and no other session's", async () => {
    const owned = await filled();
    const theirs = [
      await upload(
        `${sessionObjectPrefix(other)}checkpoints/0000000000/attempt-z/p/manifest.json`,
        encode("theirs\n"),
      ),
      await upload(
        `${SESSION_ARCHIVE_PREFIX}${other}/events-1-2-8899aabbccddeeff.jsonl.gz`,
        encode("their archive\n"),
      ),
      // Starts with the session's id, and is not under its prefix.
      await upload(`sessions/${sessionId}-copy/notes.md`, encode("near\n")),
      await upload("elsewhere/notes.md", encode("outside\n")),
    ];

    expect(await collector().purgeSession(sessionId)).toEqual({
      archiveObjects: 1,
      objects: owned,
    });

    expect(owned).toBeGreaterThan(9);
    expect(await objects.listVersions(prefix)).toEqual([]);
    expect(await objects.listVersions(archivePrefix)).toEqual([]);
    for (const entry of theirs) {
      expect(await present(versionOf(entry))).toBe(true);
    }
    // The pointer's own row too: nothing of the session is restored again.
    expect([...session.collected].sort()).toEqual([0, 1, 2]);
    expect([...session.purged].sort()).toEqual([0, 1, 2]);
  });

  test("no cleanup looks at the deletion records: not a collection, a purge, or the cleanup of a failed fork", async () => {
    await filled();
    const record = await upload(
      `${DELETION_RECORDS_PREFIX}memory/20260101T000000000Z-0a.json`,
      encode("{}"),
    );
    const listed: string[] = [];
    const failed = [other];
    const cleanup = createCheckpointCollector({
      codecs: { [runtime.engine]: codec },
      collector: {
        listVersions: (under) => {
          listed.push(under);
          return objects.listVersions(under);
        },
        purge: (entry) => objects.purge(entry),
      },
      forks: {
        failedUncleaned: async () => failed.slice(),
        markCleaned: async () => {
          failed.pop();
        },
      },
      objectProtection: "locked",
      objects,
      store: session.store,
    });
    await cleanup.collectSession(sessionId, { dryRun: false });
    await cleanup.purgeFailedForks({ batchSize: 2, dryRun: false });
    await cleanup.purgeSession(sessionId);

    expect(failed).toEqual([]);
    expect(await objects.listVersions(prefix)).toEqual([]);
    expect(
      listed.filter(
        (under) => !/^(sessions|session-archive)\/[^/]/.test(under),
      ),
    ).toEqual([]);
    expect(await present(versionOf(record))).toBe(true);
  });

  test("an audit bundle under audit-log/ stays, held, through a collection and a purge, even one filed under the session's own id", async () => {
    await filled();
    const bundles = [
      await upload(
        `${AUDIT_LOG_PREFIX}${sessionId}/receipts/2026-12-17/20261217T030405.000006Z-0011223344556677.jsonl.gz`,
        encode("audit rows\n"),
      ),
      await upload(
        `${AUDIT_LOG_PREFIX}_installation/authz_decisions/2026-12-17/20261217T030405.000006Z-8899aabbccddeeff.jsonl.gz`,
        encode("audit rows\n"),
      ),
    ];
    for (const { key, version } of bundles)
      await objects.hold?.(key, version as string);

    await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
      dryRun: false,
    });
    await collector().purgeSession(sessionId);

    expect(await objects.listVersions(prefix)).toEqual([]);
    for (const bundle of bundles)
      expect(await objects.head(bundle.key, bundle.version)).toMatchObject({
        held: true,
      });
  });

  test("stopped by a delete that failed, its rows stay counted, and the next call deletes the rest", async () => {
    const owned = await filled();
    const [refused] = await objects.listVersions(archivePrefix);
    let failures = 1;
    const failing = createCheckpointCollector({
      codecs: { [runtime.engine]: codec },
      collector: {
        listVersions: (under) => objects.listVersions(under),
        async purge(entry) {
          if (entry.key === refused?.key && failures > 0) {
            failures -= 1;
            throw new Error("AccessDenied");
          }
          await objects.purge(entry);
        },
      },
      objectProtection: "locked",
      objects,
      store: session.store,
    });

    await expect(failing.purgeSession(sessionId)).rejects.toThrow(
      "AccessDenied",
    );
    // Marked before any object went, so a backup skips the rows; not marked
    // purged, so their stored bytes stay counted until every delete worked.
    expect([...session.collected].sort()).toEqual([0, 1, 2]);
    expect([...session.purged]).toEqual([]);
    expect(await objects.listVersions(archivePrefix)).toHaveLength(1);

    const again = await failing.purgeSession(sessionId);

    expect(again?.archiveObjects).toBe(1);
    expect(again?.objects).toBeLessThan(owned);
    expect(await objects.listVersions(prefix)).toEqual([]);
    expect(await objects.listVersions(archivePrefix)).toEqual([]);
    expect([...session.purged].sort()).toEqual([0, 1, 2]);
    expect(await failing.purgeSession(sessionId)).toEqual({
      archiveObjects: 0,
      objects: 0,
    });
  });

  test("with no checkpoint committed, loses what a worker left under its prefix", async () => {
    const left = await upload(
      `${prefix}checkpoints/0000000000/attempt-a/p/workspace.bundle`,
      encode("never committed\n"),
    );

    expect(await collector().purgeSession(sessionId)).toEqual({
      archiveObjects: 0,
      objects: 1,
    });

    expect(await present(versionOf(left))).toBe(false);
    expect([...session.collected]).toEqual([]);
  });

  test("an unversioned deployment's objects are left where they are, and no row is marked", async () => {
    const owned = await filled();

    expect(
      await collector({ unversioned: true }).purgeSession(sessionId),
    ).toBeNull();

    expect(await objects.listVersions(prefix)).toHaveLength(owned);
    expect(await objects.listVersions(archivePrefix)).toHaveLength(1);
    expect([...session.collected]).toEqual([]);
  });
});

// A start_fresh or a restart makes the engine forget; it deletes no record.
// The first checkpoint of the new context is built on none, so the walk from
// the pointer stops there, and the store names what was retired.
describe("a context given up", () => {
  test("its last checkpoint's transcript and workspace stay once the new context commits; the revision below it goes as before", async () => {
    const first = await transcriptPart(0);
    const second = await transcriptPart(1);
    const revision0 = await commit(0, "attempt-a", [first]);
    const revision1 = await commit(1, "attempt-a", [first, second]);
    session.giveUpContext();
    session.state.generation = 2;
    const fresh = await transcriptPart(0, 2);
    const revision2 = await commit(2, "attempt-b", [fresh], service(), 2);
    expect(session.pointer()?.parentRevision).toBe(CHECKPOINT_ROOT_PARENT);

    await collector().collectSession(sessionId, { dryRun: false });

    for (const entry of [...revision1.versions, ...revision2.versions]) {
      expect(await present(entry)).toBe(true);
    }
    for (const part of [first, second, fresh]) {
      expect(await present(versionOf(part))).toBe(true);
    }
    // Nothing falls back below a context given up: its window is not kept.
    for (const entry of revision0.versions) {
      expect(await present(entry)).toBe(false);
    }
    expect([...session.collected]).toEqual([0]);
  });

  test("given up twice, the last checkpoint of each context stays, however often collection runs", async () => {
    const one = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [one]);
    session.giveUpContext();
    session.state.generation = 2;
    const two = await transcriptPart(0, 2);
    const revision1 = await commit(1, "attempt-b", [two], service(), 2);
    session.giveUpContext();
    session.state.generation = 3;
    const three = await transcriptPart(0, 3);
    const revision2 = await commit(2, "attempt-c", [three], service(), 3);

    await collector().collectSession(sessionId, { dryRun: false });
    await collector().collectSession(sessionId, { dryRun: false });

    for (const entry of [
      ...revision0.versions,
      ...revision1.versions,
      ...revision2.versions,
    ]) {
      expect(await present(entry)).toBe(true);
    }
    for (const part of [one, two, three]) {
      expect(await present(versionOf(part))).toBe(true);
    }
    expect([...session.collected]).toEqual([]);
  });

  // The second read is the pointer's. A retirement read with the fences, or
  // anywhere before the pointer, misses one that lands in between.
  test.each([
    ["the fences", 1],
    ["the pointer", 2],
  ])(
    "given up, and the new context committed, right after collection read %s: the retired checkpoint stays",
    async (_read, reads) => {
      const old = await transcriptPart(0);
      const revision0 = await commit(0, "attempt-a", [old]);
      // The new context's worker is bound and has saved nothing yet.
      session.state.generation = 2;
      const fresh = await transcriptPart(0, 2);
      const next = await publish(1, "attempt-b", [fresh]);
      const checkpoints = service();
      const land = async () => {
        session.giveUpContext();
        await finalizeCheckpoint(checkpoints, session.commit, {
          checkpoint: next.checkpoint,
          fence: fenceOf("attempt-b", 2),
          now: new Date(),
          sessionId,
          turnId: null,
        });
      };
      session.state.betweenReads =
        reads === 1
          ? land
          : async () => {
              session.state.betweenReads = land;
            };

      await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
        dryRun: false,
      });

      expect(session.pointer()).toMatchObject({
        parentRevision: CHECKPOINT_ROOT_PARENT,
        revision: 1,
      });
      for (const entry of [...revision0.versions, ...next.versions]) {
        expect(await present(entry)).toBe(true);
      }
      expect(await present(versionOf(old))).toBe(true);
      expect([...session.collected]).toEqual([]);
    },
  );

  test("a retired revision with no row skips the session rather than guess what to keep", async () => {
    const part = await transcriptPart(0);
    const revision0 = await commit(0, "attempt-a", [part]);
    await commit(1, "attempt-a", [part]);
    session.state.retired.push(7);

    expect(
      await collector({ maxRestoreFallbacks: 0 }).collectSession(sessionId, {
        dryRun: false,
      }),
    ).toEqual({
      status: "skipped",
      reason: "no checkpoint row for revision 7, which a context reset retired",
    });
    for (const entry of revision0.versions) {
      expect(await present(entry)).toBe(true);
    }
  });
});

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
