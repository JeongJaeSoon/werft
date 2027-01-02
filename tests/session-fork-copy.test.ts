// A session's pointer checkpoint copied to the place of a session that does
// not exist yet (createSessionForkCopier), judged by the same checkpoint
// service that serves a worker its restore plan and verifies its finalize,
// with the codec a worker's manifests are written by.
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointPointer,
  type CheckpointStore,
  createCheckpointCollector,
  createCheckpointService,
  createSessionForkCopier,
  FORK_REVISION,
  forkSessionId,
  manifestRefFor,
  type SessionForkCopy,
  type SessionForkCopyOutcome,
  sessionObjectPrefix,
} from "@werft-ai/platform";
import {
  type CommitCheckpoint,
  finalizeCheckpoint,
  structuralBundleVerifier,
} from "@werft-ai/platform/testing/checkpoints";
import {
  createCheckpointCodec,
  digestParts,
} from "@werft-ai/runtime-codec-kit";
import type {
  CheckpointManifest,
  ObjectRef,
  RuntimeFingerprint,
} from "@werft-ai/runtime-core";
import { ignoredPathsKey } from "@werft-ai/runtime-core";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import { createGitBundle } from "@werft-ai/testkit/git-bundle";
import { PARTS_NOT_FORKED } from "../packages/db/src/sessions/session-state.ts";

const codec = createCheckpointCodec({ engine: "claude", label: "Claude" });
const codecs = { claude: codec };
const workspaceBundle = await createGitBundle();
const encode = (text: string) => new TextEncoder().encode(text);
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const runtime: RuntimeFingerprint = {
  cliVersion: "2.1.270",
  engine: "claude",
  profileSha256: sha256(encode("profile")),
  sdkVersion: "0.3.270",
};
const publishId = () => randomUUID().replaceAll("-", "");

function pointerStore(initial: CheckpointPointer | null = null) {
  let pointer = initial;
  const rows: CheckpointPointer[] = initial === null ? [] : [initial];
  const store: CheckpointStore = {
    async readPointer() {
      return pointer;
    },
    async listCheckpoints(_session, { belowRevision, limit }) {
      return rows
        .filter((row) => row.revision < belowRevision)
        .sort((left, right) => right.revision - left.revision)
        .slice(0, limit);
    },
    async listPinnedCommits() {
      return [];
    },
  };
  const commit: CommitCheckpoint = async (input) => {
    const next = (pointer?.revision ?? -1) + 1;
    if (input.checkpoint.revision !== next) {
      return {
        outcome: "conflict",
        currentRevision: pointer?.revision ?? null,
      };
    }
    pointer = {
      committedAt: input.now,
      manifestRef: input.checkpoint.manifest_ref,
      manifestSha256: input.checkpoint.manifest_sha256,
      manifestVersion: input.checkpoint.manifest_version ?? null,
      parentRevision: pointer?.revision ?? null,
      revision: next,
      turnId: null,
      versionsHeld: input.versionsHeld === true,
    };
    rows.push(pointer);
    return { outcome: "committed", revision: next };
  };
  return { commit, pointer: () => pointer, store };
}

function serviceOn(
  objects: MemoryCheckpointObjectStore,
  store: CheckpointStore,
) {
  return createCheckpointService({
    codecs,
    objects,
    store,
    workspaceBundles: structuralBundleVerifier,
  });
}

async function upload(
  objects: MemoryCheckpointObjectStore,
  key: string,
  bytes: Uint8Array,
): Promise<ObjectRef> {
  const put = await objects.putImmutable(key, bytes);
  if (put.outcome === "conflict" || put.version === undefined) {
    throw new Error(`upload of ${key} did not land with a version`);
  }
  return {
    bytes: bytes.byteLength,
    key,
    sha256: sha256(bytes),
    version: put.version,
  };
}

/**
 * A source session with one committed checkpoint: a bundle, an untracked
 * file, an output, the ignored-paths note, and a transcript whose parts two
 * generations wrote under the same file name.
 */
async function sourceSession(
  objects = createMemoryCheckpointObjectStore({ versioned: true }),
  workerState?: CheckpointManifest["workerState"],
) {
  const sessionId = randomUUID();
  const prefix = sessionObjectPrefix(sessionId);
  const part = (generation: number) =>
    upload(
      objects,
      `${prefix}transcripts/generation-${String(generation).padStart(10, "0")}/project/engine-session/main/part-0000000000.jsonl`,
      encode(`{"type":"user","uuid":"${randomUUID()}"}\n`),
    );
  const pointers = pointerStore();
  // One checkpoint per generation, each naming the parts written so far.
  const commit = async (revision: number, parts: ObjectRef[]) => {
    const attemptId = `attempt-${revision}`;
    const manifestRef = manifestRefFor(
      sessionId,
      revision,
      attemptId,
      publishId(),
    );
    const directory = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
    const bundle = await upload(
      objects,
      `${directory}workspace.bundle`,
      workspaceBundle.bytes,
    );
    const notes = await upload(
      objects,
      `${directory}untracked/notes`,
      encode("fresh\n"),
    );
    const report = encode("report\n");
    const output = await upload(
      objects,
      `${directory}outputs/${sha256(report)}`,
      report,
    );
    await upload(objects, ignoredPathsKey(manifestRef), encode("{}"));
    const manifest: CheckpointManifest = {
      createdAt: "2026-12-13T00:00:00.000Z",
      cwd: "/workspace",
      engine: "claude",
      outputs: [{ ...output, path: "out/report.txt" }],
      resume: "engine-session",
      revision,
      runtime,
      sessionId,
      transcripts: {
        root: { entryCount: parts.length, parts, sha256: digestParts(parts) },
        subagents: {},
      },
      version: 2,
      ...(workerState === undefined ? {} : { workerState }),
      workspace: {
        bundle,
        gitCommit: workspaceBundle.commit,
        untracked: [{ ...notes, path: "notes.txt" }],
      },
    };
    const encoded = codec.encode(manifest);
    const stored = await upload(objects, manifestRef, encoded.bytes);
    const committed = await finalizeCheckpoint(
      serviceOn(objects, pointers.store),
      pointers.commit,
      {
        checkpoint: {
          manifest_ref: manifestRef,
          manifest_sha256: encoded.sha256,
          manifest_version: stored.version as string,
          revision,
        },
        fence: {
          attemptId,
          authRevision: 1,
          executionGeneration: revision + 1,
          leaseEpoch: 1,
          sessionId,
        },
        now: new Date(),
        sessionId,
        turnId: null,
      },
    );
    expect(committed).toEqual({ outcome: "committed", revision });
    return {
      manifestRef,
      manifestSha256: encoded.sha256,
      manifestVersion: stored.version as string,
    };
  };
  const first = await part(1);
  await commit(0, [first]);
  const pointer = await commit(1, [first, await part(2)]);
  const fork: SessionForkCopy = {
    id: forkSessionId({ ownerId: "owner", userId: "user" }, randomUUID()),
    source: {
      ...pointer,
      model: "claude-test",
      revision: 1,
      runtimeProfileScheme: 2,
      sessionId,
    },
  };
  return { fork, objects, sessionId };
}

/** One fork, handed out until a pass ends it. */
function forkQueue(fork: SessionForkCopy) {
  const outcomes: SessionForkCopyOutcome[] = [];
  const ended = new Map<string, boolean>();
  return {
    ended,
    outcomes,
    store: {
      leavesOut: PARTS_NOT_FORKED,
      async endedOutputs() {
        return new Map(ended);
      },
      async nextToCopy() {
        const last = outcomes.at(-1);
        return last === undefined || last.status === "pending" ? fork : null;
      },
      async recordCopy(_forkId: string, outcome: SessionForkCopyOutcome) {
        outcomes.push(outcome);
      },
    },
  };
}

async function copied(source: Awaited<ReturnType<typeof sourceSession>>) {
  const queue = forkQueue(source.fork);
  const copier = createSessionForkCopier({
    codecs,
    digestParts,
    objects: source.objects,
    store: queue.store,
  });
  const pass = await copier.pass({ budgetMs: 60_000 });
  if (pass?.outcome.status !== "copied") {
    throw new Error(`copy ended ${JSON.stringify(pass)}`);
  }
  return pass.outcome.checkpoint;
}

/** The forked session as its checkpoint row would have it. */
function forkedPointer(
  checkpoint: Awaited<ReturnType<typeof copied>>,
  versionsHeld = true,
) {
  return pointerStore({
    committedAt: new Date(),
    manifestRef: checkpoint.manifestRef,
    manifestSha256: checkpoint.manifestSha256,
    manifestVersion: checkpoint.manifestVersion,
    parentRevision: CHECKPOINT_ROOT_PARENT,
    revision: FORK_REVISION,
    turnId: null,
    versionsHeld,
  });
}

async function purgeEverythingOf(
  objects: MemoryCheckpointObjectStore,
  sessionId: string,
) {
  for (const entry of await objects.listVersions(
    sessionObjectPrefix(sessionId),
  )) {
    await objects.purge(entry);
  }
}

describe("the id a fork's session takes", () => {
  test("is the same for the same owner, person and request key, and another for any other", () => {
    const key = randomUUID();
    const asker = { ownerId: "owner", userId: "user" };
    expect(forkSessionId(asker, key)).toBe(forkSessionId({ ...asker }, key));
    expect(forkSessionId(asker, key)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const others = [
      forkSessionId(asker, `${key}x`),
      forkSessionId({ ...asker, ownerId: "other" }, key),
      forkSessionId({ ...asker, userId: "other" }, key),
      // No two of the three run together into the same id.
      forkSessionId({ ownerId: "owneruser", userId: "" }, key),
    ];
    expect(new Set([forkSessionId(asker, key), ...others]).size).toBe(5);
  });
});

describe("a checkpoint copied for a fork", () => {
  test("restores as the new session's own, from its own place", async () => {
    const source = await sourceSession();
    const checkpoint = await copied(source);
    const { fork, objects } = source;
    const prefix = sessionObjectPrefix(fork.id);

    const restore = await serviceOn(
      objects,
      forkedPointer(checkpoint).store,
    ).getRestorePlan({ runtime, sessionId: fork.id });

    expect(restore.status).toBe("ready");
    const manifest = codec.decode(
      (await objects.get(
        checkpoint.manifestRef,
        checkpoint.manifestVersion,
      )) as Uint8Array,
    );
    expect(manifest.sessionId).toBe(fork.id);
    expect(manifest.revision).toBe(FORK_REVISION);
    expect(manifest.resume).toBe("engine-session");
    expect(manifest.runtime).toEqual(runtime);
    const named = [
      ...manifest.transcripts.root.parts,
      manifest.workspace.bundle,
      ...manifest.workspace.untracked,
      ...(manifest.outputs ?? []).flatMap((output) =>
        "omitted" in output ? [] : [output],
      ),
    ];
    expect(named.map((ref) => ref.key.startsWith(prefix))).toEqual(
      named.map(() => true),
    );
    // Two generations wrote a part of the same name: both keep their own key.
    expect(manifest.transcripts.root.parts.map((ref) => ref.key)).toEqual([
      `${prefix}transcripts/generation-0000000001/project/engine-session/main/part-0000000000.jsonl`,
      `${prefix}transcripts/generation-0000000002/project/engine-session/main/part-0000000000.jsonl`,
    ]);
    expect(checkpoint.generation).toBe(2);
    expect(checkpoint.model).toBe("claude-test");
    expect(checkpoint.runtimeProfileScheme).toBe(2);
    expect(checkpoint.runtime).toEqual(runtime);
    expect(checkpoint.outputs).toEqual(
      (manifest.outputs ?? []).flatMap((output) =>
        "omitted" in output
          ? []
          : [{ key: output.key, bytes: output.bytes, paths: [output.path] }],
      ),
    );
    expect(
      await objects.head(ignoredPathsKey(checkpoint.manifestRef)),
    ).toBeDefined();
  });

  test("leaves out the requests a parked turn waited on", async () => {
    const source = await sourceSession(undefined, {
      pendingApprovals: [
        {
          input: { command: "make release" },
          inputHash: sha256(encode("make release")),
          kind: "permission",
          requestId: randomUUID(),
          tool: "Bash",
          toolCallId: randomUUID(),
        },
      ],
    });
    const read = async (ref: string) =>
      codec.decode((await source.objects.get(ref)) as Uint8Array);
    expect(
      (await read(source.fork.source.manifestRef)).workerState,
    ).toBeDefined();

    const copy = await read((await copied(source)).manifestRef);

    expect(copy.workerState).toBeUndefined();
  });

  test("holds the manifest and every version it names", async () => {
    const source = await sourceSession();
    const checkpoint = await copied(source);
    const { objects } = source;
    const manifest = codec.decode(
      (await objects.get(checkpoint.manifestRef)) as Uint8Array,
    );
    const held = await Promise.all(
      [
        { key: checkpoint.manifestRef, version: checkpoint.manifestVersion },
        ...manifest.transcripts.root.parts,
        manifest.workspace.bundle,
        ...manifest.workspace.untracked,
      ].map(async (ref) => (await objects.head(ref.key, ref.version))?.held),
    );
    expect(held).toEqual(held.map(() => true));
  });

  test("still restores once every object of the source session is deleted", async () => {
    const source = await sourceSession();
    const checkpoint = await copied(source);
    await purgeEverythingOf(source.objects, source.sessionId);

    const restore = await serviceOn(
      source.objects,
      forkedPointer(checkpoint).store,
    ).getRestorePlan({ runtime, sessionId: source.fork.id });

    expect(restore.status).toBe("ready");
  });

  test("is a pointer the new session's next finalize builds on, only when its row says its versions are held", async () => {
    const next = async (versionsHeld: boolean) => {
      const source = await sourceSession();
      const checkpoint = await copied(source);
      const { fork, objects } = source;
      const first = codec.decode(
        (await objects.get(checkpoint.manifestRef)) as Uint8Array,
      );
      const pointers = forkedPointer(checkpoint, versionsHeld);
      const manifestRef = manifestRefFor(
        fork.id,
        FORK_REVISION + 1,
        "attempt-b",
        publishId(),
      );
      const directory = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
      const encoded = codec.encode({
        ...first,
        revision: FORK_REVISION + 1,
        workspace: {
          ...first.workspace,
          bundle: await upload(
            objects,
            `${directory}workspace.bundle`,
            workspaceBundle.bytes,
          ),
        },
      });
      const stored = await upload(objects, manifestRef, encoded.bytes);
      return finalizeCheckpoint(
        serviceOn(objects, pointers.store),
        pointers.commit,
        {
          checkpoint: {
            manifest_ref: manifestRef,
            manifest_sha256: encoded.sha256,
            manifest_version: stored.version as string,
            revision: FORK_REVISION + 1,
          },
          fence: {
            attemptId: "attempt-b",
            authRevision: 1,
            executionGeneration: 3,
            leaseEpoch: 1,
            sessionId: fork.id,
          },
          now: new Date(),
          sessionId: fork.id,
          turnId: null,
        },
      );
    };

    expect(await next(true)).toEqual({
      outcome: "committed",
      revision: FORK_REVISION + 1,
    });
    expect((await next(false)).outcome).toBe("rejected");
  });

  test("a pass out of time holds nothing and leaves the fork for the next, which copies no object twice", async () => {
    const source = await sourceSession();
    const { fork, objects } = source;
    const queue = forkQueue(fork);
    let clock = 0;
    const copier = createSessionForkCopier({
      codecs,
      digestParts,
      // Every look at the time is a second later: the second object is late.
      now: () => {
        clock += 1_000;
        return clock;
      },
      objects,
      store: queue.store,
    });
    const prefix = sessionObjectPrefix(fork.id);

    const first = await copier.pass({ budgetMs: 1_500 });

    expect(first?.outcome).toEqual({ status: "pending" });
    const partial = await objects.listVersions(prefix);
    expect(partial.length).toBeGreaterThan(0);
    expect(
      await Promise.all(
        partial.map(
          async (entry) => (await objects.head(entry.key, entry.version))?.held,
        ),
      ),
    ).toEqual(partial.map(() => undefined));

    clock = 0;
    const second = await copier.pass({ budgetMs: 3_600_000 });

    expect(second?.outcome.status).toBe("copied");
    const versions = await objects.listVersions(prefix);
    expect(new Set(versions.map((entry) => entry.key)).size).toBe(
      versions.length,
    );
  });

  test("every pass gets further: it copies only what the fork's place lacks, and reads no copy before all are there", async () => {
    const source = await sourceSession();
    const { fork, objects } = source;
    const queue = forkQueue(fork);
    const prefix = sessionObjectPrefix(fork.id);
    const copied: string[] = [];
    const read: string[] = [];
    let clock = 0;
    // Each pass as the process it is: a copier of its own, with time for one
    // object.
    const pass = () => {
      clock = 0;
      return createSessionForkCopier({
        codecs,
        digestParts,
        now: () => {
          clock += 1_000;
          return clock;
        },
        objects: {
          ...objects,
          async copy(from, toKey) {
            copied.push(toKey);
            return objects.copy?.(from, toKey);
          },
          async head(key, version) {
            if (key.startsWith(prefix)) read.push(key);
            return objects.head(key, version);
          },
        },
        store: queue.store,
      }).pass({ budgetMs: 1_500 });
    };

    const statuses: string[] = [];
    while (statuses.at(-1) !== "copied" && statuses.length < 20) {
      const before = copied.length;
      const readBefore = read.length;
      statuses.push((await pass())?.outcome.status ?? "none");
      if (statuses.at(-1) === "pending") {
        expect(copied.length).toBe(before + 1);
        expect(read.length).toBe(readBefore);
      }
    }

    // Two transcript parts, the bundle, the untracked file and the output:
    // one a pass, the last of which goes on to the manifest.
    expect(statuses).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
      "copied",
    ]);
    // Those five and the ignored-paths note, each copied once.
    expect(new Set(copied).size).toBe(copied.length);
    expect(copied.length).toBe(6);
  });

  test("a second pass on a fork already copied answers the same checkpoint", async () => {
    const source = await sourceSession();
    const first = await copied(source);
    const again = await copied(source);

    expect(again).toEqual(first);
  });

  test("copies all but the outputs past their end, one that ends during a pass included", async () => {
    const source = await sourceSession();
    const { fork, objects } = source;
    const [output] = codec.decode(
      (await objects.get(fork.source.manifestRef)) as Uint8Array,
    ).outputs as unknown as [{ key: string; version: string }];
    await objects.purge(output);
    const queue = forkQueue(fork);
    const copier = createSessionForkCopier({
      codecs,
      digestParts,
      objects,
      store: {
        ...queue.store,
        // Read as the pass begins, then again for the object it finds gone.
        async endedOutputs() {
          const found = new Map(queue.ended);
          queue.ended.set(output.key, true);
          return found;
        },
      },
    });

    const passes = [
      await copier.pass({ budgetMs: 60_000 }),
      await copier.pass({ budgetMs: 60_000 }),
    ];

    expect(passes.map((pass) => pass?.error)).toEqual([undefined, undefined]);
    expect(passes.map((pass) => pass?.outcome)).toMatchObject([
      { status: "pending" },
      { status: "copied", checkpoint: { outputs: [], takenOutputs: [] } },
    ]);
  });

  test("fails, holding nothing, when a version the source checkpoint named is gone", async () => {
    const source = await sourceSession();
    const { fork, objects } = source;
    const sourceManifest = codec.decode(
      (await objects.get(fork.source.manifestRef)) as Uint8Array,
    );
    const bundle = sourceManifest.workspace.bundle;
    await objects.purge({ key: bundle.key, version: bundle.version as string });
    const queue = forkQueue(fork);

    const pass = await createSessionForkCopier({
      codecs,
      digestParts,
      objects,
      store: queue.store,
    }).pass({ budgetMs: 60_000 });

    expect(pass?.outcome).toMatchObject({
      status: "failed",
      reason: "source_missing",
    });
    const left = await objects.listVersions(sessionObjectPrefix(fork.id));
    expect(
      await Promise.all(
        left.map(
          async (entry) => (await objects.head(entry.key, entry.version))?.held,
        ),
      ),
    ).toEqual(left.map(() => undefined));
  });

  test("fails when the manifest is not the one the request pinned", async () => {
    const source = await sourceSession();
    const queue = forkQueue({
      ...source.fork,
      source: {
        ...source.fork.source,
        manifestSha256: sha256(encode("other")),
      },
    });

    const pass = await createSessionForkCopier({
      codecs,
      digestParts,
      objects: source.objects,
      store: queue.store,
    }).pass({ budgetMs: 60_000 });

    expect(pass?.outcome).toMatchObject({
      status: "failed",
      reason: "source_damaged",
    });
  });

  test("fails on a store that keeps no versions", async () => {
    const source = await sourceSession();
    const queue = forkQueue(source.fork);

    const pass = await createSessionForkCopier({
      codecs,
      digestParts,
      objects: createMemoryCheckpointObjectStore(),
      store: queue.store,
    }).pass({ budgetMs: 60_000 });

    expect(pass?.outcome).toMatchObject({
      status: "failed",
      reason: "store_unsupported",
    });
  });

  test("a store that throws leaves the fork waiting and hands the error back", async () => {
    const source = await sourceSession();
    const queue = forkQueue(source.fork);
    source.objects.failWrites(1);

    const pass = await createSessionForkCopier({
      codecs,
      digestParts,
      objects: source.objects,
      store: queue.store,
    }).pass({ budgetMs: 60_000 });

    expect(pass?.outcome).toEqual({ status: "pending" });
    expect(String(pass?.error)).toContain("Injected object store failure");
    expect(queue.outcomes).toEqual([{ status: "pending" }]);
  });
});

describe("what a failed fork's copy left", () => {
  test("collection deletes every version under the fork's prefix, held ones too, marks it cleaned, and leaves the source alone", async () => {
    const source = await sourceSession();
    await copied(source);
    const { fork, objects, sessionId } = source;
    const sourceVersions = await objects.listVersions(
      sessionObjectPrefix(sessionId),
    );
    const cleaned: string[] = [];
    const waiting = [fork.id];
    const collector = createCheckpointCollector({
      codecs,
      collector: objects,
      forks: {
        async failedUncleaned() {
          return waiting.filter((id) => !cleaned.includes(id));
        },
        async markCleaned(forkId) {
          cleaned.push(forkId);
        },
      },
      objectProtection: "locked",
      objects,
      store: {
        ...pointerStore().store,
        async listSessionIds() {
          return [];
        },
        async markCollected() {
          return 0;
        },
        async markPurged() {},
        async endOutputs() {
          return new Set<string>();
        },
        async outputsPurged() {},
        async readCollectionFences() {
          return null;
        },
        async readForkPinnedRevisions() {
          return [];
        },
        async readRetiredRevisions() {
          return [];
        },
        async settleCollection() {
          return false;
        },
      },
    });

    const dry = await collector.purgeFailedForks({
      batchSize: 10,
      dryRun: true,
    });

    expect(dry.forks).toBe(1);
    expect(cleaned).toEqual([]);
    expect(
      (await objects.listVersions(sessionObjectPrefix(fork.id))).length,
    ).toBe(dry.purged);

    const done = await collector.purgeFailedForks({
      batchSize: 10,
      dryRun: false,
    });

    expect(done).toEqual(dry);
    expect(cleaned).toEqual([fork.id]);
    expect(await objects.listVersions(sessionObjectPrefix(fork.id))).toEqual(
      [],
    );
    expect(await objects.listVersions(sessionObjectPrefix(sessionId))).toEqual(
      sourceVersions,
    );
  });
});
