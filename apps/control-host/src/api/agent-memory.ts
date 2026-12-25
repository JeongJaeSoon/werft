import {
  createPostgresMemoryStore,
  type Database,
  sortAgentMemory,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createMemoryService,
  type DeletionRecords,
  type MemoryService,
  type SessionPlaceReaders,
} from "@werft-ai/platform";

/**
 * The agents' memory. Behind it the files from before its folders are put in
 * theirs: what is left in none is looked at again at the next start.
 */
export function startAgentMemory(
  db: Database,
  deletions: DeletionRecords,
  readers: SessionPlaceReaders,
  logger: StructuredLogger,
): MemoryService {
  void sortAgentMemory(db, readers).then(
    ({ sorted, left }) => {
      if (sorted + left > 0) {
        logger.info("Sorted agents' memory into folders", { sorted, left });
      }
    },
    (error: unknown) =>
      logger.warn("Agents' memory could not be sorted into folders", {
        error: error instanceof Error ? error.name : "error",
      }),
  );
  return createMemoryService(createPostgresMemoryStore(db, deletions), readers);
}
