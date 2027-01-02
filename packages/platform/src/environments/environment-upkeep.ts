import {
  type FetchedFileList,
  fetchedFileAt,
} from "@werft-ai/system/fetched-files";
import { ENVIRONMENT_OBJECTS, environmentOfKey } from "./objects.ts";
import { type EnvironmentRepository, readEnvironmentPlan } from "./plan.ts";
import type {
  EnvironmentKey,
  EnvironmentPlanStore,
} from "./ports/environment-stores.ts";

/** Repositories read at once: each asks GitHub a few times. */
const READS_AT_ONCE = 10;
const SWEEP_MS = 60 * 60_000;
/** Passes a file that could not be deleted is tried at before the next sweep. */
const RETRIES = 5;

/**
 * Keeps what each repository is prepared with as its branch says, and lets go
 * of the preparations nothing starts from.
 */
export function createEnvironmentUpkeep<Stored extends { key: string }>(deps: {
  plans: EnvironmentPlanStore;
  /** Null where no App reads the repository: it is not prepared. */
  open(of: EnvironmentKey): Promise<EnvironmentRepository | null>;
  /** The preparations' files. */
  files: {
    list(): Promise<Stored[]>;
    remove(one: Stored): Promise<void>;
  };
  /** Werft's list of files; null while there is none. */
  fetchedFiles(): Promise<FetchedFileList | null>;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
  now?: () => number;
}) {
  const { plans, files, logger } = deps;
  const now = deps.now ?? Date.now;
  // At the first pass too: an installation rolled back and brought forward
  // again holds files its database has lost count of.
  let sweptAt = Number.NEGATIVE_INFINITY;
  let left: Stored[] = [];
  let retries = 0;

  /** Deletes each that can be, and keeps the others for the next pass. */
  async function remove(some: readonly Stored[]): Promise<void> {
    left = [];
    let failure: unknown;
    for (const one of some) {
      try {
        await files.remove(one);
      } catch (error) {
        failure = error;
        left.push(one);
      }
    }
    if (left.length === 0) return;
    logger.warn("Environment files not deleted", {
      files: left.length,
      error: failure,
    });
  }

  return {
    async readPlans(stopped: () => boolean): Promise<void> {
      await plans.track();
      for (;;) {
        const due = stopped() ? [] : await plans.claimReads(READS_AT_ONCE);
        await Promise.all(
          due.map(async ({ branch, commitSha, ...of }) => {
            try {
              const repository = await deps.open(of);
              const read =
                repository &&
                (await readEnvironmentPlan(repository, branch, commitSha));
              if (read) await plans.savePlan(of, { branch, ...read });
            } catch (error) {
              logger.warn("A repository's environment not read", {
                repository_id: of.repositoryId,
                error,
              });
            }
          }),
        );
        if (due.length < READS_AT_ONCE) return;
      }
    },

    /** Has prepared again what the list now vouches for whole. */
    async askListed(): Promise<void> {
      const waiting = await plans.unverified();
      if (waiting.length === 0) return;
      const list = await deps.fetchedFiles();
      for (const { urls, ...key } of waiting) {
        const known = urls.every(
          (url) => fetchedFileAt(list, new URL(url))?.state === "listed",
        );
        if (known) await plans.ask(key);
      }
    },

    /** A file goes once no preparation it could be of has a use for it. */
    async clean(): Promise<void> {
      if ((await plans.forget()) > 0) sweptAt = Number.NEGATIVE_INFINITY;
      const at = now();
      if (at - sweptAt < SWEEP_MS) {
        retries += 1;
        if (left.length > 0 && retries <= RETRIES) await remove(left);
        return;
      }
      // The bucket holds the sessions' checkpoints too.
      const stored = (await files.list())
        .filter(({ key }) => key.startsWith(ENVIRONMENT_OBJECTS))
        .map((one) => ({ one, id: environmentOfKey(one.key) }));
      const ids = [...new Set(stored.flatMap(({ id }) => id ?? []))];
      // The database's clock may differ from this one.
      await plans.lost(ids, new Date(at - SWEEP_MS));
      const standing = await plans.standing(ids);
      sweptAt = at;
      retries = 0;
      await remove(
        stored
          .filter(({ id }) => id === null || !standing.has(id))
          .map(({ one }) => one),
      );
    },
  };
}
