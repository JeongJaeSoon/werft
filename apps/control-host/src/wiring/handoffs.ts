import { createPostgresHandoffStore, type Database } from "@werft-ai/db";
import {
  createHandoffPass,
  type ReadBefore,
  type StoredSourceSet,
} from "@werft-ai/platform";

type PassDeps = Parameters<typeof createHandoffPass>[0];

/**
 * The posts an agent's message rests on, as what a session's input read
 * before it. Who wrote them is kept with the message, so they are not read
 * again as posts of the input's own.
 */
const readBefore = (sources: unknown): ReadBefore => ({
  sources: { direct: [], inherited: [] },
  ...(sources === null ? {} : { restsOn: sources as StoredSourceSet }),
  standings: [],
});

/** The pass that carries work agents hand each other on. */
export const wireHandoffs = (
  db: Database,
  sessions: PassDeps["sessions"],
  logger: PassDeps["logger"],
) =>
  createHandoffPass({
    store: createPostgresHandoffStore(db, (id, error) =>
      logger.warn("Handoff not settled", {
        handoff_id: id,
        error: String(error),
      }),
    ),
    sessions,
    readBefore,
    logger,
  });
