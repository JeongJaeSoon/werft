import {
  createPostgresConversationStore,
  createPostgresLookAroundPosts,
  createPostgresRoutineBudgetLines,
  createPostgresRoutinePausedLines,
  createPostgresRoutineRunLines,
  createPostgresRoutineRunNotices,
  createPostgresRoutineRunTurns,
  createPostgresRoutineStore,
  createPostgresSecretStore,
  createPostgresSessionLinkStore,
  createPostgresSlackAppStore,
  type Database,
  dropUnopenedSessionLink,
  endSourceDeletedSession,
  endWriterGoneSession,
  lookAroundRead,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createThreadSessionRouter,
  runRoutinePass,
  type SecretBox,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type { Pool } from "pg";
import { slackApiUrlFrom } from "../api/slack-config.ts";
import { slackCarriedAuthors } from "../wiring/carried-authors.ts";
import {
  slackSharingNow,
  wireChannelReadGate,
} from "../wiring/channel-reading.ts";
import { agentSlackBotToken, createSlackBotApi } from "../wiring/chat-slack.ts";
import { wireLookAroundRuns } from "../wiring/look-around-watch.ts";
import { wirePackageUpdates } from "../wiring/package-updates.ts";
import { withPersonRoutineRuns } from "../wiring/person-routine-runs.ts";
import { wireRoutineRunPlaces } from "../wiring/routine-run-places.ts";
import {
  slackApiOptions,
  wireSlackRoutineThreadFinder,
} from "../wiring/slack-api.ts";
import type { slackCatalog } from "./catalog.ts";
import { slackLookAroundChannels } from "./look-around-channels.ts";
import { slackRoutineDigestPass } from "./routine-digests.ts";
import { slackSessionServices } from "./session-services.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The pass's step that opens routines' runs and reads the open ones for
 * their end. A run waits its turn in its thread's conversation line behind
 * the mentions before it; its session is made as a mention's is, asked as its
 * routine; its line needs the step to run before the outbox is drained.
 */
export function slackRoutineRuns(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Environment;
  logger: StructuredLogger;
  secretKey: SecretBox;
  catalog: ReturnType<typeof slackCatalog>;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  /** How long one pass may run, past which its claims are taken over. */
  claimMs: number;
  slackApiUrl?: string;
  fetch?: typeof fetch;
}) {
  const { db, logger } = deps;
  const services = slackSessionServices(deps);
  const { authorization, controls, sessions, channelMembers } = services;
  const store = createPostgresRoutineStore(db);
  const links = createPostgresSessionLinkStore(db);
  const threads = createThreadSessionRouter({
    links,
    sessions,
    conversations: createPostgresConversationStore(db),
  });
  const botApi = createSlackBotApi(
    slackApiOptions({
      ...deps,
      apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(deps.environment),
    }),
  );
  const apps = createPostgresSlackAppStore(db, deps.secretKey);
  const pass: Parameters<typeof runRoutinePass>[0] = {
    store,
    threadFinder: wireSlackRoutineThreadFinder({
      apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(deps.environment),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      appStore: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: () => createPostgresSecretStore(db, deps.secretKey),
    }),
    ...wireRoutineRunPlaces({
      db,
      authorization,
      apps,
      sharingOf: slackSharingNow({
        db,
        secretKey: deps.secretKey,
        slack: botApi,
      }),
      guestsIn: services.channelGuests.guestsIn,
    }),
    packageUpdates: wirePackageUpdates(db),
    notice: createPostgresRoutineRunNotices(db, deps.outbox),
    ...createPostgresRoutineRunLines(db, deps.outbox),
    codeChannels: services.codeChannels.gate,
    members: channelMembers,
    pausedMissed: createPostgresRoutinePausedLines(db, deps.outbox),
    budgetShort: createPostgresRoutineBudgetLines(db, deps.outbox),
    postLookAroundProposals: createPostgresLookAroundPosts(db),
    postDigests: slackRoutineDigestPass({ ...deps, channelMembers }),
    turns: createPostgresRoutineRunTurns(db, deps.secretKey),
    threads,
    dropUnopenedLink: (link) => dropUnopenedSessionLink(db, link),
    ...wireLookAroundRuns({ db, catalog: deps.catalog, logger }),
    channels: slackLookAroundChannels({
      db,
      secretKey: deps.secretKey,
      catalog: deps.catalog,
      gate: wireChannelReadGate({
        db,
        apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(deps.environment),
        ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
        appStore: apps,
        secrets: () => createPostgresSecretStore(db, deps.secretKey),
        logger,
        access: { authorization, channelMembers },
      }),
      claimMs: deps.claimMs,
    }),
    readFor: (runId) => lookAroundRead(db, runId),
    carriedAuthors: slackCarriedAuthors({
      db,
      slack: botApi,
      botToken: (workspaceId, agentId) =>
        agentSlackBotToken(
          { apps, secrets: createPostgresSecretStore(db, deps.secretKey) },
          workspaceId,
          agentId,
        ),
      logger,
    }),
    sessions,
    endSourceDeletedSession: (sessionId) =>
      endSourceDeletedSession(db, controls, sessionId),
    endWriterGoneSession: (sessionId) =>
      endWriterGoneSession(db, controls, sessionId),
    links,
    logger,
  };
  return withPersonRoutineRuns(
    { ...deps, authorization, sessions, botApi },
    (options) => runRoutinePass(pass, options),
  );
}
