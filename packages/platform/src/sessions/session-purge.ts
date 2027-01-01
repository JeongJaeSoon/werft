import type { UploadsPurge } from "../checkpoints/index.ts";
import type {
  SessionPurge,
  SessionPurgeClaim,
  SessionPurgeObjects,
} from "./ports/session-purge.ts";

/**
 * What one run of the purge did. `objectsNotCounted` is the sessions purged
 * whose objects were left where they are, uncounted.
 */
export type SessionPurgeRun = {
  purged: number;
  takenOver: number;
  waiting: number;
  failed: number;
  events: number;
  turns: number;
  checkpoints: number;
  otherRows: number;
  objects: number;
  archiveObjects: number;
  objectsNotCounted: number;
  uploads: number;
  /** Sessions an earlier release purged, gone over again. */
  earlier: number;
  /** What was still left of those: rows, and objects. */
  earlierRows: number;
  earlierObjects: number;
};

/**
 * One run of the purge of sessions deleted as long unused. Each claimed
 * session's objects go first, then its rows, then its end: a delete of
 * objects that fails leaves every row, so what counts the stored bytes still
 * counts them, and the run that takes the claim over starts with the objects
 * again. A session that fails is heard by `onFailure` and the run goes on.
 * Last go the uploads of the messages and sessions that are gone, which no
 * session's own objects are.
 *
 * `objects` is what lets go of a session's objects: null for a deployment
 * with no object store, and answering null where the store holds nothing.
 * Either way the objects stay and the receipt says they were not counted.
 */
export async function purgeDeletedSessions(input: {
  steps: SessionPurge;
  objects: {
    purgeSession(
      sessionId: string,
    ): Promise<{ archiveObjects: number; objects: number } | null>;
    purgeUploads(options: UploadsPurge): Promise<number>;
  } | null;
  onFailure?: (error: unknown) => void;
}): Promise<SessionPurgeRun> {
  const run: SessionPurgeRun = {
    purged: 0,
    takenOver: 0,
    waiting: 0,
    failed: 0,
    events: 0,
    turns: 0,
    checkpoints: 0,
    otherRows: 0,
    objects: 0,
    archiveObjects: 0,
    objectsNotCounted: 0,
    uploads: 0,
    earlier: 0,
    earlierRows: 0,
    earlierObjects: 0,
  };
  const failed = (error: unknown) => {
    run.failed += 1;
    input.onFailure?.(error);
  };
  const { steps } = input;
  const purge = async (claimed: readonly SessionPurgeClaim[]) => {
    for (const claim of claimed) {
      try {
        const gone =
          (await input.objects?.purgeSession(claim.sessionId)) ?? null;
        const objects: SessionPurgeObjects =
          gone === null
            ? { archiveObjects: 0, objects: 0, objectsLeft: "not_counted" }
            : { ...gone, objectsLeft: 0 };
        const rows = await steps.rows(claim.sessionId);
        // False when another run ended it: that run counted it.
        if (!(await steps.finish(claim, { rows, objects }))) continue;
        run.purged += 1;
        if (claim.takenOver) run.takenOver += 1;
        run.events += rows.events;
        run.turns += rows.turns;
        run.checkpoints += rows.checkpoints;
        run.otherRows += rows.other;
        run.objects += objects.objects;
        run.archiveObjects += objects.archiveObjects;
        if (gone === null) run.objectsNotCounted += 1;
      } catch (error) {
        failed(error);
      }
    }
  };
  // Batch after batch, until one has none ready: what is left is for the next
  // day, and a run stopped here is taken up by it.
  for (;;) {
    const { claimed, waiting } = await steps.claim(failed);
    run.waiting = waiting;
    if (claimed.length === 0) break;
    await purge(claimed);
  }
  try {
    for (const sessionId of await steps.purgedBefore()) {
      try {
        const gone = (await input.objects?.purgeSession(sessionId)) ?? null;
        const rows = await steps.rows(sessionId);
        await steps.cleared(sessionId);
        run.earlier += 1;
        run.earlierRows +=
          rows.events + rows.turns + rows.checkpoints + rows.other;
        run.earlierObjects += gone ? gone.objects + gone.archiveObjects : 0;
      } catch (error) {
        failed(error);
      }
    }
  } catch (error) {
    failed(error);
  }
  try {
    run.uploads =
      (await input.objects?.purgeUploads({
        dryRun: false,
        deletedOnly: true,
      })) ?? 0;
  } catch (error) {
    failed(error);
  }
  return run;
}
