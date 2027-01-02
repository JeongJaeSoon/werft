import type {
  CheckpointManifest,
  CheckpointObjectStore,
  CheckpointTranscripts,
  ObjectRef,
  TranscriptArchiveList,
} from "@werft-ai/runtime-core";
import {
  parseTranscriptArchiveList,
  TRANSCRIPT_ARCHIVE_DIRECTORY,
  transcriptArchiveListNumber,
  transcriptBytes,
  transcriptGenerationOf,
  transcriptParts,
} from "@werft-ai/runtime-core";
import { keepSet, parentOf, readBounded } from "./checkpoint-support.ts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointFence,
  type CheckpointPointer,
  type CheckpointStore,
} from "./ports/checkpoint-store.ts";

/** One finalize's reads, which its checks share. */
export type CommittedReads = {
  pointer(): Promise<CheckpointPointer | null>;
  manifest(
    checkpoint: CheckpointPointer,
  ): Promise<CheckpointManifest | undefined>;
};

type Candidate = {
  fence: CheckpointFence;
  manifest: CheckpointManifest;
  reads: CommittedReads;
  revision: number;
  /** The session's object prefix. */
  prefix: string;
};

async function committedAt(
  store: CheckpointStore,
  { fence, reads }: Candidate,
  revision: number,
): Promise<[CheckpointPointer, CheckpointManifest] | undefined> {
  const [row] = await store.listCheckpoints(fence.sessionId, {
    belowRevision: revision + 1,
    limit: 1,
  });
  if (row?.revision !== revision) return undefined;
  const manifest = await reads.manifest(row);
  return manifest === undefined ? undefined : [row, manifest];
}

/**
 * Finalize only, and only in `locked`, where garbage collection runs
 * a transcript part the finalizing attempt's generation did not
 * write must be one the checkpoint the candidate builds on names, by the
 * same version rule collection keeps it by. That checkpoint is the pointer
 * — the candidate commits only as the revision after it — or, for an
 * attempt a fallback restored, the pointer's parent; a locked restore
 * falls back no further. A worker inherits parts only from what it
 * restored, and every commit of its own carries them on, so a legitimate
 * candidate never trips this.
 *
 * This is the fence between finalize and collection. Collection takes a
 * part only when its generation is below the session's and no retained
 * checkpoint names it. A part of the attempt's own generation is out of its
 * reach while the attempt can still commit. Any other part a committable
 * candidate names is named by a checkpoint collection keeps: the pointer it
 * read, and its parent, or — for a pointer committed after that read —
 * one of those, by the same rule applied to every commit in between.
 * Without it a worker could name an old part collection had just given
 * up, have it held, see the hold released and the version deleted, and
 * still win the CAS.
 *
 * A pointer already past the candidate's parent needs no check: the CAS
 * refuses the candidate, and the pointer never moves back.
 */
export async function strayTranscriptPart(
  deps: { maxRestoreFallbacks: number; store: CheckpointStore },
  candidate: Candidate,
): Promise<string | undefined> {
  const { fence, manifest, prefix, reads, revision } = candidate;
  const foreign = transcriptParts(manifest.transcripts).filter((ref) => {
    // A key outside the mirror's generation directories is nothing
    // collection reaches, so there is no race to fence.
    const generation = transcriptGenerationOf(ref.key, prefix);
    return generation !== undefined && generation !== fence.executionGeneration;
  });
  if (foreign.length === 0) return undefined;
  const pointer = await reads.pointer();
  if (pointer !== null && pointer.revision > revision - 1) return undefined;
  const base = keepSet();
  const outside = () => foreign.find((ref) => !base.has(ref));
  if (pointer?.revision === revision - 1) {
    const manifestOfPointer = await reads.manifest(pointer);
    if (manifestOfPointer !== undefined) {
      base.addManifest(pointer, manifestOfPointer);
    }
    const parent = parentOf(pointer);
    if (
      outside() !== undefined &&
      parent !== null &&
      deps.maxRestoreFallbacks > 0
    ) {
      const found = await committedAt(deps.store, candidate, parent);
      if (found !== undefined) base.addManifest(...found);
    }
  }
  const stray = outside();
  return stray === undefined
    ? undefined
    : `manifest names transcript part ${stray.key}${stray.version === undefined ? "" : ` (version ${stray.version})`}, which generation ${fence.executionGeneration} did not write and the checkpoint it builds on does not name`;
}

/**
 * Why a candidate would lose part of the conversation it goes on with: a
 * transcript smaller than in the checkpoint it builds on, some of whose parts
 * are neither in the candidate nor in the session's archive. A worker
 * shortens a long conversation only after it archived what it leaves out, so
 * this stops one that went wrong before the pointer moves and the parts can
 * be collected.
 *
 * A new conversation (another `resume`, or the first checkpoint after a
 * start_fresh) owes the old one nothing.
 */
export async function lostTranscriptPart(
  deps: {
    maxListBytes: number;
    objects: CheckpointObjectStore;
    store: CheckpointStore;
  },
  candidate: Candidate,
): Promise<string | undefined> {
  const { fence, manifest, reads, revision } = candidate;
  const pointer = await reads.pointer();
  if (pointer?.revision !== revision - 1) return undefined;
  let before = await reads.manifest(pointer);
  let left = leftOut(before, manifest);
  if (left.length === 0) return undefined;
  const basis = await deps.store.checkpointBasis?.(fence);
  const parent = basis === undefined ? pointer.revision : basis?.parentRevision;
  if (parent == null || parent === CHECKPOINT_ROOT_PARENT) return undefined;
  if (parent !== pointer.revision) {
    before = (await committedAt(deps.store, candidate, parent))?.[1];
    left = leftOut(before, manifest);
    if (left.length === 0) return undefined;
  }
  const archived = await archivedParts(deps, candidate.prefix);
  const lost = left.find((part) => !archived.has(part.sha256));
  return lost === undefined
    ? undefined
    : `manifest leaves out transcript part ${lost.key} of revision ${parent}, which is not in the session's archive`;
}

/** The parts of every transcript that is smaller in `after`, less those `after` still names. */
function leftOut(
  before: CheckpointManifest | undefined,
  after: CheckpointManifest,
): ObjectRef[] {
  if (before === undefined || before.resume !== after.resume) return [];
  const still = new Set(
    transcriptParts(after.transcripts).map(({ sha256 }) => sha256),
  );
  const now = byTranscript(after.transcripts);
  return [...byTranscript(before.transcripts)].flatMap(([label, parts]) =>
    transcriptBytes(now.get(label) ?? []) < transcriptBytes(parts)
      ? parts.filter((part) => !still.has(part.sha256))
      : [],
  );
}

function byTranscript(
  transcripts: CheckpointTranscripts,
): Map<string, readonly ObjectRef[]> {
  return new Map([
    ["", transcripts.root.parts],
    ...Object.entries(transcripts.subagents).map(
      ([label, { parts }]): [string, readonly ObjectRef[]] => [label, parts],
    ),
  ]);
}

/** The sha256 of each part the archive's lists name, where the object holding it is there. */
async function archivedParts(
  deps: { maxListBytes: number; objects: CheckpointObjectStore },
  prefix: string,
): Promise<ReadonlySet<string>> {
  const archived = new Set<string>();
  const keys = new Set(
    await deps.objects.list(`${prefix}${TRANSCRIPT_ARCHIVE_DIRECTORY}/`),
  );
  for (const key of keys) {
    if (transcriptArchiveListNumber(key) === undefined) continue;
    const bytes = await readBounded(
      deps.objects,
      key,
      undefined,
      deps.maxListBytes,
    );
    if (bytes === undefined || bytes === "over") continue;
    let list: TranscriptArchiveList;
    try {
      list = parseTranscriptArchiveList(bytes);
    } catch {
      continue;
    }
    for (const part of list.replacements) archived.add(part);
    for (const object of Object.values(list.transcripts).flat()) {
      if (!keys.has(object.key)) continue;
      for (const part of object.parts) archived.add(part);
    }
  }
  return archived;
}
