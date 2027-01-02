import { TURN_FILES_OBJECT_DIRECTORY } from "@werft-ai/contracts";
import {
  type CheckpointCodec,
  type CheckpointManifest,
  type CheckpointObjectStore,
  TRANSCRIPT_MIRROR_DIRECTORY,
  transcriptGenerationOf,
} from "@werft-ai/runtime-core";
import {
  DEFAULT_MAX_RESTORE_FALLBACKS,
  type ObjectProtection,
  sessionObjectPrefix,
} from "./checkpoint-service.ts";
import {
  engineOf,
  inBatches,
  keepSet,
  own,
  parentOf,
  sha256,
} from "./checkpoint-support.ts";
import type {
  CheckpointCollectionStore,
  CheckpointObjectCollector,
  StoredObjectVersion,
} from "./ports/checkpoint-collection.ts";
import type { CheckpointPointer } from "./ports/checkpoint-store.ts";
import type { SessionForkCleanupStore } from "./ports/session-fork-store.ts";

/** `deletedOnly`: none but those whose message or session was deleted. */
export type UploadsPurge = { dryRun: boolean; deletedOnly?: boolean };

export type CheckpointCollectorDependencies = {
  codecs: Readonly<Record<string, CheckpointCodec>>;
  collector: CheckpointObjectCollector;
  /**
   * The files attached to the session's messages it may still keep, by id;
   * left out, none of its files is looked at.
   */
  files?: { kept(sessionId: string): Promise<ReadonlySet<string>> };
  /** The files the session's agent handed over, kept as long as it is. */
  handed?: {
    objects(
      sessionId: string,
    ): Promise<readonly { key: string; version: string | null }[]>;
  };
  /** Left out, no upload is looked at. */
  uploads?: {
    /** `MessageFileStore.dropUnheld`. */
    dropUnheld(options: UploadsPurge): Promise<number>;
    /**
     * Of these, the ones whose upload is the only copy there is; with
     * `deletedOnly`, every one still kept a row of.
     */
    waiting(
      ids: readonly string[],
      options: Pick<UploadsPurge, "deletedOnly">,
    ): Promise<ReadonlySet<string>>;
  };
  /** Left out, no failed fork's copies are looked for. */
  forks?: SessionForkCleanupStore;
  /**
   * How many committed revisions below the pointer stay restorable. Must be
   * the CheckpointService's `maxRestoreFallbacks`: a smaller value here
   * releases revisions a fallback restore would still reach for.
   */
  maxRestoreFallbacks?: number;
  objectProtection: ObjectProtection;
  /** Reads manifests; the collector never writes through it. */
  objects: Pick<CheckpointObjectStore, "get">;
  store: CheckpointCollectionStore;
};

export type SessionCollection =
  | { kept: number; purged: number; status: "collected" }
  | { reason: string; status: "skipped" };

/**
 * A session's archived events live under `<this><session id>/`: outside the
 * prefix a worker's object route is confined to, and outside what a
 * collection lists.
 */
export const SESSION_ARCHIVE_PREFIX = "session-archive/";

/** Where uploads wait for the session that takes them: `<workspace>/<id>`. */
export const UPLOADS_OBJECT_PREFIX = "uploads/";
const UPLOADS_READ_AT_ONCE = 1_000;

/**
 * Under a session's prefix, the files sent in its messages from the console
 * and those its agent handed over. Neither is a directory v0.6 lists: its
 * collection deletes what it does not know from the ones it does, and it may
 * run on this data again after a rollback.
 */
export const MESSAGE_FILES_OBJECT_DIRECTORY = "message-files";
export const HANDED_FILES_OBJECT_DIRECTORY = "handed-files";

// A revision is a 32-bit integer where it is stored; none reaches its end.
const REVISION_END = 2 ** 31 - 1;

/**
 * Releases and deletes the checkpoint objects no restore can reach and no
 * finalize can still commit: attempt directories under
 * `<session>/checkpoints/<revision>/<attempt>/` and transcript parts under
 * `<session>/transcripts/generation-<n>/`, the files whose message or
 * themselves were deleted where they were posted, and the outputs past their
 * end, whatever checkpoint names them. The first two only ever grow more
 * true, so reading the database before listing the objects needs no lock —
 * only the order the two reads run in (`collectSession`).
 * What each condition keeps and lets go is in `checkpoint-collector.test.ts`.
 */
export function createCheckpointCollector(
  deps: CheckpointCollectorDependencies,
) {
  const { codecs, collector, objects, store } = deps;
  const window = deps.maxRestoreFallbacks ?? DEFAULT_MAX_RESTORE_FALLBACKS;

  async function row(
    sessionId: string,
    revision: number,
  ): Promise<CheckpointPointer | undefined> {
    const [found] = await store.listCheckpoints(sessionId, {
      belowRevision: revision + 1,
      limit: 1,
    });
    return found?.revision === revision ? found : undefined;
  }

  /** The committed checkpoints a restore of this session may still read. */
  async function restorable(
    sessionId: string,
    pointer: CheckpointPointer | null,
    fallbackRevision: number | null,
    pinnedRevisions: readonly number[],
    retiredRevisions: readonly number[],
  ): Promise<CheckpointPointer[] | string> {
    const rows = new Map<number, CheckpointPointer>();
    const walk = async (start: CheckpointPointer) => {
      let next = start;
      for (let depth = 0; ; depth += 1) {
        rows.set(next.revision, next);
        const parent = depth < window ? parentOf(next) : null;
        if (parent === null) return undefined;
        const found = await row(sessionId, parent);
        if (found === undefined) {
          return `no checkpoint row for revision ${parent}, which revision ${next.revision} was built on`;
        }
        next = found;
      }
    };
    const broken = pointer === null ? undefined : await walk(pointer);
    if (broken !== undefined) return broken;
    // The session runs on the fallback base, and its next commit is built on
    // it: that commit's own window then reaches below the base, so the base's
    // chain stays as the pointer's does.
    if (fallbackRevision !== null) {
      const base = await row(sessionId, fallbackRevision);
      if (base === undefined) {
        return `no checkpoint row for fallback revision ${fallbackRevision}`;
      }
      const brokenBase = await walk(base);
      if (brokenBase !== undefined) return brokenBase;
    }
    for (const revision of pinnedRevisions) {
      const pinned = await row(sessionId, revision);
      if (pinned === undefined) {
        return `no checkpoint row for revision ${revision}, which a push request pinned`;
      }
      const brokenPin = await walk(pinned);
      if (brokenPin !== undefined) return brokenPin;
    }
    // Kept as a record, not to restore from: nothing falls back below a
    // context given up, so its window is not walked. Its own manifest names
    // every transcript part and workspace object of that context.
    for (const revision of retiredRevisions) {
      const retired = await row(sessionId, revision);
      if (retired === undefined) {
        return `no checkpoint row for revision ${revision}, which a context reset retired`;
      }
      rows.set(retired.revision, retired);
    }
    return [...rows.values()];
  }

  /**
   * The manifest as its row committed it, or a reason it cannot be trusted
   * to say what to keep. Read by the version the row recorded, the way a
   * restore reads it.
   */
  async function manifestOf(
    checkpoint: CheckpointPointer,
  ): Promise<CheckpointManifest | string> {
    const bytes = await objects.get(
      checkpoint.manifestRef,
      checkpoint.manifestVersion ?? undefined,
    );
    const label = `revision ${checkpoint.revision} manifest ${checkpoint.manifestRef}`;
    if (bytes === undefined) return `${label} is missing`;
    if (sha256(bytes) !== checkpoint.manifestSha256) {
      return `${label} does not match its digest`;
    }
    const engine = engineOf(bytes);
    const codec = engine === undefined ? undefined : own(codecs, engine);
    if (codec === undefined) return `${label} has no codec`;
    try {
      return codec.decode(bytes);
    } catch (error) {
      return `${label} does not decode: ${(error as Error).message}`;
    }
  }

  async function collectSession(
    sessionId: string,
    options: { dryRun: boolean },
  ): Promise<SessionCollection> {
    if (deps.objectProtection !== "locked") {
      return {
        status: "skipped",
        reason:
          "objectProtection is unversioned: nothing is held, and a checkpoint names keys rather than versions",
      };
    }
    // Fences first, pointer second. An attempt fenced by now committed
    // whatever it ever will before this read, so the pointer read after it
    // covers that commit. The other order loses it: the pointer is read,
    // the attempt commits the next revision and is released, and its fresh
    // pointer's directory then reads as a fenced attempt's garbage.
    // A fallback base recorded after this read needs nothing more: a locked
    // restore falls back one hop at most (`judgeEarlier` refuses damage), so
    // that base is the pointer's parent, and a commit built on it can reach
    // no further back than the pointer's own window already keeps.
    const fences = await store.readCollectionFences(sessionId);
    if (fences === null) {
      return { status: "skipped", reason: "session does not exist" };
    }
    const files = await droppedFiles(sessionId);
    if (!options.dryRun) await release(files);
    const pointer = await store.readPointer(sessionId);
    // Pins after the pointer: a request made after this read pins the
    // pointer it sees, which is this one or newer and so kept anyway.
    const pinned = await store.readForkPinnedRevisions(sessionId);
    // Retired after the pointer too, not with the fences: a context given up
    // and the first commit of the new one may both land between those two
    // reads, and the pointer read then no longer reaches the retired
    // revision. Read here, a retirement it misses is of this pointer or a
    // newer one, which is kept or not yet collectible.
    const retired = await store.readRetiredRevisions(sessionId);
    const rows = await restorable(
      sessionId,
      pointer,
      fences.fallbackRevision,
      pinned,
      retired,
    );
    if (typeof rows === "string") return { status: "skipped", reason: rows };
    const manifests: [CheckpointPointer, CheckpointManifest][] = [];
    for (const checkpoint of rows) {
      const manifest = await manifestOf(checkpoint);
      if (typeof manifest === "string") {
        return { status: "skipped", reason: manifest };
      }
      manifests.push([checkpoint, manifest]);
    }
    // Once nothing can skip the session any more: what is marked here is
    // deleted below, and a pass that fails on the way is made good by the next.
    const ended = await store.endOutputs(sessionId, options);
    const keep = keepSet();
    for (const [checkpoint, manifest] of manifests) {
      keep.addManifest(checkpoint, manifest, ended);
    }
    // After the pointer: one handed over since is in a checkpoint kept above.
    for (const { key, version } of (await deps.handed?.objects(sessionId)) ??
      []) {
      keep.add(key, version ?? undefined);
    }
    const pointerRevision = pointer?.revision ?? -1;
    const sessionPrefix = sessionObjectPrefix(sessionId);
    const directories = `${sessionPrefix}checkpoints/`;
    const doomed: StoredObjectVersion[] = [];
    let kept = 0;
    for (const entry of await collector.listVersions(directories)) {
      const directory = attemptDirectory(entry.key, directories);
      const collectible =
        ended.has(entry.key) ||
        (directory !== undefined &&
          (directory.revision <= pointerRevision ||
            fences.fencedAttemptIds.has(directory.attemptId)));
      if (collectible && !keep.has(entry)) doomed.push(entry);
      else kept += 1;
    }
    // A dead generation's tail past its last checkpoint, and parts only a
    // revision this collection gave up named. The generation is read with
    // the fences, before the pointer, for the same reason they are.
    const mirror = `${sessionPrefix}${TRANSCRIPT_MIRROR_DIRECTORY}/`;
    for (const entry of await collector.listVersions(mirror)) {
      const generation = transcriptGenerationOf(entry.key, sessionPrefix);
      const collectible =
        generation !== undefined && generation < fences.executionGeneration;
      if (collectible && !keep.has(entry)) doomed.push(entry);
      else kept += 1;
    }
    if (!options.dryRun) {
      const collected =
        pointer === null
          ? null
          : {
              keep: rows.map((checkpoint) => checkpoint.revision),
              throughRevision: pointer.revision,
            };
      if (collected !== null) {
        await store.markCollected(sessionId, collected);
      }
      await release(doomed);
      if (collected !== null) {
        await store.markPurged(sessionId, collected);
      }
      if (ended.size > 0) await store.outputsPurged(sessionId, ended);
    }
    return {
      status: "collected",
      kept,
      purged: doomed.length + files.length,
    };
  }

  // Listed before the rows are read: a file is named by its row before it is
  // stored, so one listed here and named nowhere is one deleted since.
  async function droppedFiles(
    sessionId: string,
  ): Promise<StoredObjectVersion[]> {
    if (deps.files === undefined) return [];
    const stored: StoredObjectVersion[] = [];
    for (const directory of [
      TURN_FILES_OBJECT_DIRECTORY,
      MESSAGE_FILES_OBJECT_DIRECTORY,
    ]) {
      const prefix = `${sessionObjectPrefix(sessionId)}${directory}/`;
      stored.push(...(await collector.listVersions(prefix)));
    }
    if (stored.length === 0) return [];
    const kept = await deps.files.kept(sessionId);
    const idOf = (key: string) =>
      key.slice(key.lastIndexOf("/") + 1).replace(/\..*$/, "");
    return stored.filter(({ key }) => !kept.has(idOf(key)));
  }

  // The one place a hold is lifted (hold-release-paths.test.ts).
  function release(doomed: StoredObjectVersion[]) {
    return inBatches(doomed, 32, (entry) => collector.purge(entry));
  }

  /**
   * Lets go of every object of a session being purged: all under its prefix,
   * and its archived events. Nothing of it is restored again, so nothing is
   * kept and no manifest is read. Its checkpoint rows are marked as a
   * collection marks them, before the objects go, so a backup that meets
   * them skips them. The counts are of versions deleted by this call; one
   * that finds an earlier call's work done counts none. Null where nothing
   * is held: such a store names no versions to delete.
   */
  async function purgeSession(
    sessionId: string,
  ): Promise<{ archiveObjects: number; objects: number } | null> {
    if (deps.objectProtection !== "locked") return null;
    // Not the pointer: once a purge deleted the row it names, reading it
    // refuses, and a purge taken over comes through here again.
    const [newest] = await store.listCheckpoints(sessionId, {
      belowRevision: REVISION_END,
      limit: 1,
    });
    const all =
      newest === undefined
        ? null
        : { keep: [], throughRevision: newest.revision };
    if (all !== null) await store.markCollected(sessionId, all);
    const owned = await collector.listVersions(sessionObjectPrefix(sessionId));
    const archived = await collector.listVersions(
      `${SESSION_ARCHIVE_PREFIX}${sessionId}/`,
    );
    await release([...owned, ...archived]);
    if (all !== null) await store.markPurged(sessionId, all);
    return { archiveObjects: archived.length, objects: owned.length };
  }

  /**
   * Deletes what the copies of failed forks left: every version under the
   * prefix of the session each would have opened, held or not. No session
   * row was ever made for one, so nothing else reads there. The copy pass
   * only records the failure; lifting a hold stays with collection.
   */
  async function purgeFailedForks(options: {
    batchSize: number;
    dryRun: boolean;
  }): Promise<{ forks: number; purged: number }> {
    const totals = { forks: 0, purged: 0 };
    if (deps.forks === undefined || deps.objectProtection !== "locked") {
      return totals;
    }
    for (;;) {
      const ids = await deps.forks.failedUncleaned(options.batchSize);
      for (const forkId of ids) {
        const left = await collector.listVersions(sessionObjectPrefix(forkId));
        if (!options.dryRun) {
          await release(left);
          await deps.forks.markCleaned(forkId);
        }
        totals.forks += 1;
        totals.purged += left.length;
      }
      // A dry run marks none cleaned, so the next read would be this one.
      if (options.dryRun || ids.length < options.batchSize) return totals;
    }
  }

  /**
   * Deletes the uploads a session has its own copy of, those no message took
   * in time and those whose message or session was deleted. Listed before the rows
   * are read: a row is written before its object, so one listed here and
   * named nowhere is one let go of since.
   */
  async function purgeUploads(options: UploadsPurge): Promise<number> {
    if (deps.uploads === undefined || deps.objectProtection !== "locked") {
      return 0;
    }
    const stored = await collector.listVersions(UPLOADS_OBJECT_PREFIX);
    const dropped = await deps.uploads.dropUnheld(options);
    const idOf = (key: string) => key.slice(key.lastIndexOf("/") + 1);
    const doomed: StoredObjectVersion[] = [];
    for (let at = 0; at < stored.length; at += UPLOADS_READ_AT_ONCE) {
      const some = stored.slice(at, at + UPLOADS_READ_AT_ONCE);
      const waiting = await deps.uploads.waiting(
        some.map(({ key }) => idOf(key)),
        options,
      );
      doomed.push(...some.filter(({ key }) => !waiting.has(idOf(key))));
    }
    if (options.dryRun) return doomed.length + dropped;
    await release(doomed);
    return doomed.length;
  }

  return {
    collectSession,
    purgeFailedForks,
    purgeUploads,
    purgeSession,

    /**
     * Every session not settled, `batchSize` at a time. A session that fails
     * is reported and the rest still run: one unreadable bucket prefix must
     * not keep every other session's garbage forever. A session collected
     * here may be settled, which later passes then skip.
     */
    async collect(options: {
      batchSize: number;
      dryRun: boolean;
      onSession?: (
        sessionId: string,
        result: SessionCollection | { error: unknown; status: "failed" },
      ) => void;
    }): Promise<{
      failed: number;
      purged: number;
      sessions: number;
      settled: number;
    }> {
      const totals = { failed: 0, purged: 0, sessions: 0, settled: 0 };
      let after: string | null = null;
      for (;;) {
        const ids = await store.listSessionIds({
          after,
          limit: options.batchSize,
        });
        for (const sessionId of ids) {
          totals.sessions += 1;
          try {
            const result = await collectSession(sessionId, options);
            if (result.status === "collected") {
              totals.purged += result.purged;
              if (
                !options.dryRun &&
                (await store.settleCollection(sessionId))
              ) {
                totals.settled += 1;
              }
            }
            options.onSession?.(sessionId, result);
          } catch (error) {
            totals.failed += 1;
            options.onSession?.(sessionId, { status: "failed", error });
          }
        }
        if (ids.length < options.batchSize) return totals;
        after = ids.at(-1) ?? null;
      }
    },
  };
}

/**
 * `<prefix><revision>/<attempt>/…` as `manifestRefFor` mints it. Anything
 * else under the prefix was not written by a checkpoint publish and is not
 * this collector's to judge.
 */
function attemptDirectory(
  key: string,
  prefix: string,
): { attemptId: string; revision: number } | undefined {
  const match = /^(\d{10})\/([^/]+)\/./.exec(key.slice(prefix.length));
  if (match === null || !key.startsWith(prefix)) return undefined;
  return { revision: Number(match[1]), attemptId: match[2] as string };
}
