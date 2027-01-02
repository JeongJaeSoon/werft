import { environmentOfKey } from "./objects.ts";
import { type EnvironmentRepository, readEnvironmentPlan } from "./plan.ts";
import type {
  EnvironmentKey,
  EnvironmentPlanStore,
} from "./ports/environment-stores.ts";

/** Repositories read at once: each asks GitHub a few times. */
const READS_AT_ONCE = 10;
const SWEEP_MS = 60 * 60_000;

/**
 * Keeps what each repository is prepared with as its branch says, and lets go
 * of the preparations nothing starts from.
 */
export function createEnvironmentUpkeep<Stored extends { key: string }>(deps: {
  plans: EnvironmentPlanStore;
  /** Null where no App reads the repository: it is not prepared. */
  open(of: EnvironmentKey): Promise<EnvironmentRepository | null>;
  /** The preparations' files; null where no object store is kept. */
  files: {
    list(): Promise<Stored[]>;
    remove(one: Stored): Promise<void>;
  } | null;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
  now?: () => number;
}) {
  const { plans, files, logger } = deps;
  const now = deps.now ?? Date.now;
  // At the first pass too: an installation rolled back and brought forward
  // again holds files its database has lost count of.
  let sweptAt = Number.NEGATIVE_INFINITY;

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

    /** A file goes once no preparation it could be of has a use for it. */
    async clean(): Promise<void> {
      const gone = await plans.forget();
      if (files === null || (gone === 0 && now() - sweptAt < SWEEP_MS)) return;
      const stored = (await files.list()).map((one) => ({
        one,
        id: environmentOfKey(one.key),
      }));
      const standing = await plans.standing([
        ...new Set(stored.flatMap(({ id }) => id ?? [])),
      ]);
      for (const { one, id } of stored) {
        if (id === null || !standing.has(id)) await files.remove(one);
      }
      sweptAt = now();
    },
  };
}
