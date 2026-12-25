import {
  createPostgresHandoffStore,
  type Database,
  endHandedSession,
} from "@werft-ai/db";
import {
  createHandoffPass,
  mergeSources,
  type ReadBefore,
  sourceSetOf,
  storedSourceSet,
} from "@werft-ai/platform";

type PassDeps = Parameters<typeof createHandoffPass>[0];

/**
 * The posts agents' messages rest on, as what a session's input read before
 * it. Who wrote them is kept with the messages, so they are not read again
 * as posts of the input's own.
 */
function readBefore(sources: readonly unknown[]): ReadBefore {
  const sets = sources.map(sourceSetOf);
  const direct = mergeSources(sets.map((set) => set.direct));
  const inherited = mergeSources(sets.map((set) => set.inherited));
  const restsOn = storedSourceSet({
    direct: direct.keys,
    inherited: inherited.keys,
    overflow:
      direct.overflow || inherited.overflow || sets.some((set) => set.overflow),
  });
  return {
    sources: { direct: [], inherited: [] },
    ...(restsOn === null ? {} : { restsOn }),
    standings: [],
  };
}

/** The pass that carries work agents hand each other on. */
export const wireHandoffs = (
  db: Database,
  sessions: PassDeps["sessions"],
  controls: Parameters<typeof endHandedSession>[1],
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
    endSession: (sessionId) => endHandedSession(db, controls, sessionId),
    readBefore,
    logger,
  });
