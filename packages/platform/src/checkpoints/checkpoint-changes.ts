import {
  CHECKPOINT_CHANGE_FILES_MAX,
  CHECKPOINT_CHANGE_PATH_MAX,
  INT4_MAX,
} from "@werft-ai/contracts";
import {
  type CheckpointManifest,
  type ObjectRef,
  type UntrackedFile,
  untrackedFiles,
  type WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import { chainOf } from "./checkpoint-support.ts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointFence,
  type CheckpointPointer,
  type CheckpointStore,
} from "./ports/checkpoint-store.ts";
import {
  type ChangedOutput,
  type CheckpointChanges,
  type CheckpointFileChangeRecord,
  changedOutputs,
} from "./ports/checkpoint-verifier.ts";
import type {
  WorkspaceBundleFile,
  WorkspaceDiff,
  WorkspaceDiffBase,
} from "./ports/workspace-bundle-verifier.ts";

/**
 * What the changes are counted from. A parent's commit comes with the
 * bundles that hold it, which the finalize opens too when the candidate's
 * chain does not include them.
 */
export type ChangesFrom =
  | {
      readonly chain: readonly ObjectRef[];
      readonly commit: string;
      readonly needs?: readonly string[];
      /**
       * A candidate that builds on a repository is counted against that one:
       * its parent does not, and would have all of it counted as changed.
       */
      readonly beforeRepository?: true;
    }
  | { readonly upstream: true };

/**
 * What a finalize asks git to count, and, once the bundles are verified,
 * what git answered (`diff`: null when it could not say).
 */
export type ChangesRequest = {
  readonly baseRevision: number | null;
  readonly baseUntracked: readonly WorkspaceArtifact[];
  readonly from: ChangesFrom;
  diff?: WorkspaceDiff | null;
};

/**
 * What the candidate is counted against: the revision the commit will record
 * as its parent, which is the one the attempt restored, or for a history's
 * first revision the commit the session's branch shares with its upstream.
 * Undefined, and nothing counted, for a session without a repository and
 * for a parent whose manifest cannot be read. Never throws: counting must
 * not stand in the way of the commit.
 */
export async function changesBasis(
  store: Pick<CheckpointStore, "checkpointBasis" | "listCheckpoints">,
  fence: CheckpointFence,
  manifestOf: (
    checkpoint: CheckpointPointer,
  ) => Promise<CheckpointManifest | undefined>,
): Promise<ChangesRequest | undefined> {
  if (store.checkpointBasis === undefined) return undefined;
  try {
    const basis = await store.checkpointBasis(fence);
    if (basis === null || !basis.repository) return undefined;
    const parent = basis.parentRevision;
    if (
      parent === null ||
      parent === CHECKPOINT_ROOT_PARENT ||
      basis.replacedBase
    ) {
      return {
        baseRevision: parent,
        baseUntracked: [],
        from: { upstream: true },
      };
    }
    const [row] = await store.listCheckpoints(fence.sessionId, {
      belowRevision: parent + 1,
      limit: 1,
    });
    const manifest =
      row?.revision === parent ? await manifestOf(row) : undefined;
    return manifest === undefined
      ? undefined
      : {
          baseRevision: parent,
          baseUntracked: manifest.workspace.untracked,
          from: {
            chain: chainOf(manifest.workspace),
            commit: manifest.workspace.gitCommit,
            ...(manifest.workspace.remoteBase !== undefined
              ? { needs: manifest.workspace.remoteBase.needs }
              : basis.attachedOnly && { beforeRepository: true }),
          },
        };
  } catch {
    return undefined;
  }
}

/** What reading one bundle of a chain to a file of its own answered. */
type LinkRead =
  | { readonly problem: unknown }
  | {
      readonly body:
        | {
            readonly bytes: number;
            readonly sha256: string;
            readonly status: "read";
          }
        | { readonly status: "over" }
        | undefined;
      readonly path: string;
    };

/**
 * What the verifier is asked to count from. A chain that started over holds
 * nothing of its parent's commit, so the parent's bundles come along, only to
 * count against: `read` spools one, in a file named after `spooled` and its
 * place. Whatever keeps them from being read, within `room` bytes each, leaves
 * the count out, not the checkpoint.
 */
export async function diffFromOf(
  changes: ChangesRequest | undefined,
  workspace: CheckpointManifest["workspace"],
  read: (index: number, link: ObjectRef, room: number) => Promise<LinkRead>,
  spooled: number,
  room: number,
): Promise<{ diffFrom?: WorkspaceDiffBase }> {
  const from = changes?.from;
  if (from === undefined) return {};
  if (!("commit" in from)) return { diffFrom: from };
  if (from.beforeRepository && workspace.remoteBase !== undefined) {
    return { diffFrom: { upstream: true } };
  }
  const chain = chainOf(workspace);
  const parent = {
    commit: from.commit,
    ...(from.needs === undefined ? {} : { needs: from.needs }),
  };
  const tip = from.chain[from.chain.length - 1];
  if (
    chain.some((link) => link.key === tip?.key && link.sha256 === tip.sha256)
  ) {
    return { diffFrom: parent };
  }
  try {
    const bundles: WorkspaceBundleFile[] = [];
    for (const [at, link] of from.chain.entries()) {
      const spool = await read(spooled + at, link, room);
      if (
        "problem" in spool ||
        spool.body?.status !== "read" ||
        spool.body.sha256 !== link.sha256
      ) {
        return { diffFrom: parent };
      }
      bundles.push({
        bytes: spool.body.bytes,
        key: link.key,
        path: spool.path,
      });
    }
    return { diffFrom: { ...parent, bundles } };
  } catch {
    return { diffFrom: parent };
  }
}

export type RecordedChanges = {
  /**
   * The out/ files new or changed since the revision right before; none when
   * that one's manifest cannot be read.
   */
  changedOutputs?: readonly ChangedOutput[];
  /** What it changed, when that could be counted. */
  changes?: CheckpointChanges;
};

/** What a finalize records of what the verified candidate `revision` changed. */
export async function recordedChanges(
  request: ChangesRequest | undefined,
  manifest: CheckpointManifest,
  revision: number,
  reads: {
    pointer(): Promise<CheckpointPointer | null>;
    manifest(at: CheckpointPointer): Promise<CheckpointManifest | undefined>;
  },
): Promise<RecordedChanges> {
  const changes = changesOf(request, manifest);
  const before = async () => {
    if (revision === 0) return [];
    const pointer = await reads.pointer();
    if (pointer?.revision !== revision - 1) return undefined;
    const committed = await reads.manifest(pointer);
    return committed && (committed.outputs ?? []);
  };
  const outputs = await before().catch(() => undefined);
  return {
    ...(changes && { changes }),
    ...(outputs && {
      changedOutputs: changedOutputs(outputs, manifest.outputs ?? []),
    }),
  };
}

/** The changes a verified candidate records, when git counted them. */
function changesOf(
  request: ChangesRequest | undefined,
  manifest: CheckpointManifest,
): CheckpointChanges | undefined {
  if (request?.diff == null) return undefined;
  return checkpointChangesOf({
    baseRevision: request.baseRevision,
    baseUntracked: request.baseUntracked,
    diff: request.diff,
    untracked: manifest.workspace.untracked,
  });
}

/** At most CHECKPOINT_CHANGE_PATH_MAX characters, never half of one. */
export function cutChangePath(path: string): string {
  const characters = [...path];
  return characters.length <= CHECKPOINT_CHANGE_PATH_MAX
    ? path
    : characters.slice(0, CHECKPOINT_CHANGE_PATH_MAX).join("");
}

function contentOf(file: UntrackedFile): string {
  return JSON.stringify(file.parts.map((part) => [part.sha256, part.bytes]));
}

function filesOf(untracked: readonly WorkspaceArtifact[]): UntrackedFile[] {
  const read = untrackedFiles(untracked);
  return "files" in read ? read.files : [];
}

/**
 * The git diff of the tracked tree plus every untracked file the base did
 * not have with the same content, which counts as added without lines: its
 * bytes are in the object store, not in git, and were not read to count
 * them. Names are kept up to CHECKPOINT_CHANGE_FILES_MAX; the totals count
 * every file.
 */
export function checkpointChangesOf(input: {
  baseRevision: number | null;
  baseUntracked: readonly WorkspaceArtifact[];
  diff: WorkspaceDiff;
  untracked: readonly WorkspaceArtifact[];
}): CheckpointChanges {
  const before = new Map(
    filesOf(input.baseUntracked).map((file) => [file.path, contentOf(file)]),
  );
  const added = filesOf(input.untracked).filter(
    (file) => before.get(file.path) !== contentOf(file),
  );
  const files: CheckpointFileChangeRecord[] = [
    ...input.diff.files.map((file) => ({
      additions: file.additions === null ? null : clampCount(file.additions),
      binary: file.binary,
      deletions: file.deletions === null ? null : clampCount(file.deletions),
      path: cutChangePath(file.path),
      previousPath:
        file.previousPath === null ? null : cutChangePath(file.previousPath),
      untracked: false,
    })),
    ...added.map((file) => ({
      additions: null,
      binary: false,
      deletions: null,
      path: cutChangePath(file.path),
      previousPath: null,
      untracked: true,
    })),
  ].slice(0, CHECKPOINT_CHANGE_FILES_MAX);
  return {
    additions: clampCount(input.diff.additions),
    baseRevision: input.baseRevision,
    deletions: clampCount(input.diff.deletions),
    files,
    filesChanged: clampCount(input.diff.filesChanged + added.length),
  };
}

/** Every count is stored in an INT4 column. */
const clampCount = (count: number) => Math.min(count, INT4_MAX);
