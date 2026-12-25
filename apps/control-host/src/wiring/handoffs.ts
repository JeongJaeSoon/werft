import {
  createPostgresHandoffStore,
  type Database,
  endHandedSession,
} from "@werft-ai/db";
import {
  createHandoffPass,
  handoffPart,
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

/**
 * Work agents hand each other: the tools of the built-in `werft` server they
 * do it with, and the pass that carries it on.
 */
export function wireHandoffs(
  db: Database,
  deps: Pick<PassDeps, "sessions" | "logger"> &
    Omit<Parameters<typeof handoffPart>[0], "store"> & {
      controls: Parameters<typeof endHandedSession>[1];
    },
) {
  const { agents, controls, logger, place, sessions } = deps;
  const store = createPostgresHandoffStore(db, (id, error) =>
    logger.warn("Handoff not settled", {
      handoff_id: id,
      error: String(error),
    }),
  );
  return {
    tools: handoffPart({ store, agents, place }),
    pass: createHandoffPass({
      store,
      sessions,
      endSession: (sessionId) => endHandedSession(db, controls, sessionId),
      readBefore,
      logger,
    }),
  };
}
