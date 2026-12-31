import {
  createPostgresAgentBudgetStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresRoutineCardStore,
  createPostgresRoutineStore,
  createPostgresSharedChannelReader,
  createPostgresSurfaceBindingStore,
  type Database,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  type ChannelGuestsReadable,
  type ChannelSharingReadable,
  channelNameGate,
  channelSharingNow,
  createRoutineCards,
  createRoutineService,
  type RoutineService,
  type RoutineStore,
  type RoutineThreadFinder,
  type SessionStartChannels,
  type SurfaceBindingService,
} from "@werft-ai/platform";
import { wireLookAroundWatch } from "./look-around-watch.ts";
import { wireCompanyMasking } from "./masking-rules.ts";
import { wirePackageUpdates } from "./package-updates.ts";
import { wireRoutineRunPlaces } from "./routine-run-places.ts";

export type ConsoleRoutinesDeps = {
  db: Database;
  authorization: AuthorizationPolicy;
  threads: RoutineThreadFinder;
  channelMembers: Parameters<typeof createRoutineService>[0]["members"];
  channelSharing: ChannelSharingReadable;
  channelGuests: ChannelGuestsReadable;
  startChannels: SessionStartChannels;
  slackBindings: Pick<SurfaceBindingService, "watchSlackChannel">;
  appStore: Parameters<typeof wireRoutineRunPlaces>[0]["apps"];
  catalog: Parameters<typeof wireLookAroundWatch>[0]["catalog"];
};

/** The console's routines, over its own store or the one given. */
export type ConsoleRoutines = (store?: RoutineStore) => RoutineService;

/** One set of rules for the console, and for what is asked of an agent. */
export function wireConsoleRoutines(
  deps: ConsoleRoutinesDeps,
): ConsoleRoutines {
  const { db, authorization } = deps;
  const { guestsIn } = deps.channelGuests;
  const sharingOf = channelSharingNow({
    sharing: deps.channelSharing,
    switchesOf: createPostgresSharedChannelReader(db).switchesOf,
  });
  const rules = {
    authorization,
    bindings: createPostgresSurfaceBindingStore(db),
    github: createPostgresAgentGitHubStore(db),
    workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
    threads: deps.threads,
    budgets: createPostgresAgentBudgetStore(db),
    checked: wireCompanyMasking(db).checked,
    members: deps.channelMembers,
    channelNames: channelNameGate(deps.startChannels),
    sharingOf,
    guestsIn,
    watchChannel: deps.slackBindings.watchSlackChannel,
    runs: {
      placeOf: wireRoutineRunPlaces({
        db,
        authorization,
        apps: deps.appStore,
        sharingOf,
        guestsIn,
      }),
      watched: wireLookAroundWatch({ db, catalog: deps.catalog }),
      packageUpdates: wirePackageUpdates(db),
    },
  };
  return (store = createPostgresRoutineStore(db)) =>
    createRoutineService({ ...rules, store });
}

/** The cards an agent puts up for what a person asked it in words. */
export const wireRoutineCards = (db: Database, consoleOver: ConsoleRoutines) =>
  createRoutineCards({
    cards: createPostgresRoutineCardStore(db),
    routines: createPostgresRoutineStore(db),
    consoleOver,
    console: consoleOver(),
    checked: wireCompanyMasking(db).checked,
  });
