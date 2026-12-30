import {
  createPostgresAgentBudgetStore,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresBoundReplyStore,
  createPostgresJudgmentBufferStore,
  createPostgresRoutineStore,
  createPostgresSessionLinkStore,
  createPostgresSurfaceBindingStore,
  type Database,
  providerRefused,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  routineRunPlaces,
  routineRunThreads,
  threadRoutes,
} from "@werft-ai/platform";

/** One judgment of a routine's run for the pass and for a run a person starts. */
export function wireRoutineRunPlaces(
  deps: {
    db: Database;
    authorization: AuthorizationPolicy;
  } & Pick<
    Parameters<typeof routineRunPlaces>[0],
    "apps" | "sharingOf" | "guestsIn"
  >,
) {
  const { db, authorization, apps, sharingOf, guestsIn } = deps;
  const store = createPostgresRoutineStore(db);
  return routineRunPlaces({
    holdOf: store.holdOf,
    agents: createPostgresAgentStore(db),
    identities: createPostgresAgentIdentityStore(db),
    bindings: createPostgresSurfaceBindingStore(db),
    places: createPostgresJudgmentBufferStore(db),
    apps,
    thread: routineRunThreads({
      threads: { route: threadRoutes(createPostgresSessionLinkStore(db)) },
      work: createPostgresBoundReplyStore(db),
      sessions: store,
      authorization,
    }),
    budgets: createPostgresAgentBudgetStore(db),
    providerRefused: (call) => providerRefused(db, call),
    sharingOf,
    guestsIn,
  });
}
