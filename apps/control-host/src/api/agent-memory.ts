import {
  createPostgresMemoryStore,
  type Database,
  purgeMemoryOfDeletedAgents,
  sortAgentMemory,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createMemoryService,
  type DeletionRecords,
  type MemoryService,
  type SessionPlaceReaders,
} from "@werft-ai/platform";
import { wireCompanyMasking } from "../wiring/masking-rules.ts";

/**
 * The agents' memory. Behind it what is left of deleted agents' goes, and
 * then the files from before its folders are put in theirs: what either did
 * not get to is looked at again at the next start.
 */
export function startAgentMemory(
  db: Database,
  deletions: DeletionRecords,
  readers: SessionPlaceReaders,
  logger: Pick<StructuredLogger, "info" | "warn">,
  passes = { purgeMemoryOfDeletedAgents, sortAgentMemory },
): MemoryService {
  void passes
    .purgeMemoryOfDeletedAgents(db, deletions)
    .then(
      (agents) => {
        if (agents > 0) {
          logger.info("Deleted what was left of deleted agents' memory", {
            agents,
          });
        }
      },
      (error: unknown) =>
        logger.warn(
          "What is left of deleted agents' memory could not be deleted; the next start tries again",
          { error },
        ),
    )
    .then(() => passes.sortAgentMemory(db, readers))
    .then(
      ({ sorted, left }) => {
        if (sorted + left > 0) {
          logger.info("Sorted agents' memory into folders", { sorted, left });
        }
      },
      (error: unknown) =>
        logger.warn("Agents' memory could not be sorted into folders", {
          error,
        }),
    );
  return createMemoryService(
    createPostgresMemoryStore(db, deletions),
    readers,
    wireCompanyMasking(db).rulesOf,
  );
}
