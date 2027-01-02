import {
  createPostgresAgentBudgetStore,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresBoundReplyStore,
  createPostgresConversationStore,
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
  talkRunPlaces,
  threadRoutes,
} from "@werft-ai/platform";

/** One judgment of where a routine's run opens, for the pass and for a run a person starts. */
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
  const any = {
    holdOf: store.holdOf,
    agents: createPostgresAgentStore(db),
    budgets: createPostgresAgentBudgetStore(db),
    providerRefused: (call: Parameters<typeof providerRefused>[1]) =>
      providerRefused(db, call),
  };
  const placeOf = routineRunPlaces({
    ...any,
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
    sharingOf,
    guestsIn,
  });
  return {
    placeOf,
    talkPlaceOf: talkRunPlaces({
      ...any,
      talkStanding: store.talkStanding,
      conversations: createPostgresConversationStore(db),
    }),
  };
}
