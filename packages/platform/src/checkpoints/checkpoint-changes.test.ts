import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import type {
  CheckpointManifest,
  WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import {
  changesBasis,
  checkpointChangesOf,
  cutChangePath,
  diffFromOf,
} from "./checkpoint-changes.ts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointFence,
  type CheckpointPointer,
  type CheckpointStore,
} from "./ports/checkpoint-store.ts";
import type {
  WorkspaceDiff,
  WorkspaceDiffFile,
} from "./ports/workspace-bundle-verifier.ts";

const fence: CheckpointFence = {
  attemptId: "att_1",
  authRevision: 0,
  executionGeneration: 1,
  leaseEpoch: 1,
  sessionId: crypto.randomUUID(),
};

function untracked(path: string, contents: string): WorkspaceArtifact {
  return {
    bytes: contents.length,
    key: `k/${path}`,
    path,
    sha256: createHash("sha256").update(contents).digest("hex"),
  };
}

const tracked = (path: string): WorkspaceDiffFile => ({
  additions: 1,
  binary: false,
  deletions: 0,
  path,
  previousPath: null,
});

const diff = (files: WorkspaceDiffFile[], filesChanged = files.length) =>
  ({
    additions: files.length,
    deletions: 0,
    files,
    filesChanged,
  }) satisfies WorkspaceDiff;

describe("checkpointChangesOf", () => {
  test("keeps 200 files by name and counts every one in the totals", () => {
    const files = Array.from({ length: 250 }, (_, at) => tracked(`f${at}`));
    const changes = checkpointChangesOf({
      baseRevision: 3,
      baseUntracked: [],
      diff: { ...diff(files), additions: 250, deletions: 7 },
      untracked: [untracked("new.txt", "x")],
    });
    expect(changes.files).toHaveLength(200);
    expect(changes.files.at(-1)?.path).toBe("f199");
    expect(changes.filesChanged).toBe(251);
    expect(changes.additions).toBe(250);
    expect(changes.deletions).toBe(7);
    expect(changes.baseRevision).toBe(3);
  });

  test("counts an untracked file new or changed since the base as added, without lines", () => {
    const changes = checkpointChangesOf({
      baseRevision: 1,
      baseUntracked: [
        untracked("same.txt", "kept"),
        untracked("edited.txt", "before"),
      ],
      diff: diff([tracked("src/a.ts")]),
      untracked: [
        untracked("same.txt", "kept"),
        untracked("edited.txt", "after"),
        untracked("new.txt", "fresh"),
      ],
    });
    expect(changes.files).toEqual([
      { ...tracked("src/a.ts"), untracked: false },
      {
        additions: null,
        binary: false,
        deletions: null,
        path: "edited.txt",
        previousPath: null,
        untracked: true,
      },
      {
        additions: null,
        binary: false,
        deletions: null,
        path: "new.txt",
        previousPath: null,
        untracked: true,
      },
    ]);
    expect(changes.filesChanged).toBe(3);
    // The lines of untracked files were never counted.
    expect(changes.additions).toBe(1);
  });

  test("a count past INT4 is stored as INT4's largest, per file as in the totals", () => {
    const INT4_MAX = 2_147_483_647;
    const huge = { ...tracked("generated.json"), additions: 3_000_000_000 };
    const changes = checkpointChangesOf({
      baseRevision: 1,
      baseUntracked: [],
      diff: {
        additions: 3_000_000_001,
        deletions: 4_000_000_000,
        files: [{ ...huge, deletions: 4_000_000_000 }],
        filesChanged: 1,
      },
      untracked: [],
    });
    expect(changes.additions).toBe(INT4_MAX);
    expect(changes.deletions).toBe(INT4_MAX);
    expect(changes.files[0]?.additions).toBe(INT4_MAX);
    expect(changes.files[0]?.deletions).toBe(INT4_MAX);
  });

  test("cuts a long path and a renamed file's old one at 512 characters, never inside one", () => {
    const long = `${"a".repeat(511)}😀tail`;
    const changes = checkpointChangesOf({
      baseRevision: null,
      baseUntracked: [],
      diff: diff([{ ...tracked(long), previousPath: long }]),
      untracked: [],
    });
    expect(changes.files[0]?.path).toBe(`${"a".repeat(511)}😀`);
    expect(changes.files[0]?.previousPath).toBe(`${"a".repeat(511)}😀`);
    expect(cutChangePath("short")).toBe("short");
  });
});

describe("changesBasis", () => {
  const commit = randomBytes(20).toString("hex");
  const baseUntracked = [untracked("notes.md", "n")];
  const parentRow = (revision: number): CheckpointPointer =>
    ({ revision }) as CheckpointPointer;
  const link = (name: string) => ({
    bytes: 10,
    key: `k/${name}`,
    sha256: createHash("sha256").update(name).digest("hex"),
  });
  const chain = [link("first"), link("second")];
  const manifest = {
    workspace: {
      baseBundles: chain.slice(0, 1),
      bundle: chain[1],
      gitCommit: commit,
      untracked: baseUntracked,
    },
  } as unknown as CheckpointManifest;

  function store(
    basis: Awaited<ReturnType<NonNullable<CheckpointStore["checkpointBasis"]>>>,
    rows: CheckpointPointer[] = [],
  ) {
    const asked: number[] = [];
    return {
      asked,
      store: {
        checkpointBasis: async () => basis,
        listCheckpoints: async (
          _: string,
          options: { belowRevision: number },
        ) => {
          asked.push(options.belowRevision);
          return rows;
        },
      },
    };
  }

  test("a revision built on another is counted against that one's commit and untracked files, with its chain", async () => {
    const { asked, store: built } = store(
      { parentRevision: 4, repository: true },
      [parentRow(4)],
    );
    expect(await changesBasis(built, fence, async () => manifest)).toEqual({
      baseRevision: 4,
      baseUntracked,
      from: { chain, commit },
    });
    expect(asked).toEqual([5]);
  });

  test("a candidate is counted against the repository it builds on where its parent is from before the session attached one", async () => {
    const basis = { parentRevision: 4, repository: true, attachedOnly: true };
    const remoteBase = { commits: [commit], needs: [commit] };
    const light: CheckpointManifest = {
      ...manifest,
      workspace: { ...manifest.workspace, remoteBase },
    };
    const diffFrom = async (
      parent: CheckpointManifest,
      candidate: CheckpointManifest,
      of:
        | typeof basis
        | { parentRevision: number; repository: boolean } = basis,
    ) => {
      const { store: built } = store(of, [parentRow(4)]);
      const request = await changesBasis(built, fence, async () => parent);
      const read = async () => {
        throw new Error("the candidate's chain holds the parent");
      };
      const asked = await diffFromOf(request, candidate.workspace, read, 2, 1);
      return { base: request?.baseRevision, ...asked };
    };

    expect(await diffFrom(manifest, light)).toEqual({
      base: 4,
      diffFrom: { upstream: true },
    });
    // Neither builds on one, both do, or the session has one of its own.
    expect((await diffFrom(manifest, manifest)).diffFrom).toEqual({ commit });
    expect((await diffFrom(light, light)).diffFrom).toEqual({
      commit,
      needs: [commit],
    });
    const own = { parentRevision: 4, repository: true };
    expect((await diffFrom(manifest, light, own)).diffFrom).toEqual({ commit });
  });

  test("counts against the new base after the workspace was replaced", async () => {
    // The old checkpoint is still there, but the workspace it described is
    // not: the new history starts at the commit the fresh clone is on, and
    // nothing of the old one, its commit or its untracked files, is read.
    const { asked, store: replaced } = store(
      { parentRevision: CHECKPOINT_ROOT_PARENT, repository: true },
      [parentRow(4)],
    );
    expect(await changesBasis(replaced, fence, async () => manifest)).toEqual({
      baseRevision: CHECKPOINT_ROOT_PARENT,
      baseUntracked: [],
      from: { upstream: true },
    });
    expect(asked).toEqual([]);
  });

  test.each([
    ["the session's first", null],
    ["the first after start_fresh", CHECKPOINT_ROOT_PARENT],
  ])("%s is counted against the upstream", async (_, parentRevision) => {
    const { store: first } = store({ parentRevision, repository: true });
    expect(await changesBasis(first, fence, async () => manifest)).toEqual({
      baseRevision: parentRevision,
      baseUntracked: [],
      from: { upstream: true },
    });
  });

  test.each([
    [
      "a session without a repository",
      { parentRevision: 2, repository: false },
      [parentRow(2)],
      manifest,
    ],
    ["a session gone", null, [], manifest],
    [
      "a parent row that is not there",
      { parentRevision: 2, repository: true },
      [parentRow(1)],
      manifest,
    ],
    [
      "a parent manifest that cannot be read",
      { parentRevision: 2, repository: true },
      [parentRow(2)],
      undefined,
    ],
  ] as const)("%s is not counted", async (_, basis, rows, read) => {
    const { store: odd } = store(basis, [...rows]);
    expect(await changesBasis(odd, fence, async () => read)).toBeUndefined();
  });

  test("counts against the new base after the workspace was replaced", async () => {
    const { asked, store: built } = store(
      { parentRevision: 4, repository: true, replacedBase: true },
      [parentRow(4)],
    );

    expect(await changesBasis(built, fence, async () => manifest)).toEqual({
      baseRevision: 4,
      baseUntracked: [],
      from: { upstream: true },
    });
    expect(asked).toEqual([]);
  });

  test("a store that fails, or cannot say, leaves the commit uncounted rather than failed", async () => {
    const failing = {
      checkpointBasis: async () => {
        throw new Error("database gone");
      },
      listCheckpoints: async () => [],
    };
    expect(await changesBasis(failing, fence, async () => manifest)).toBe(
      undefined,
    );
    expect(
      await changesBasis(
        { listCheckpoints: async () => [] },
        fence,
        async () => manifest,
      ),
    ).toBeUndefined();
  });
});
