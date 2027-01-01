import {
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresBotTalkFacts,
  createPostgresBoundReplyStore,
  createPostgresChannelIntroductionStore,
  createPostgresChannelMemberStore,
  createPostgresConversationCalls,
  createPostgresConversationStore,
  createPostgresConversationTurnQueue,
  createPostgresJudgmentBufferStore,
  createPostgresLinkedAccountStore,
  createPostgresMentionTurnStatuses,
  createPostgresSecretStore,
  createPostgresSessionLinkStore,
  createPostgresSessionRestartStore,
  createPostgresSessionStops,
  createPostgresSlackAppStore,
  createPostgresSlackEmojiStore,
  createPostgresSlackInboundEventStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  createPostgresThreadConversationReads,
  createPostgresTurnInterrupts,
  type Database,
  getSlackAppSettings,
  takeMentionCarried,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createConversationCalls,
  createInterruptService,
  createSessionStop,
  type SecretBox,
  type SurfaceInboundEventStore,
} from "@werft-ai/platform";
import type { Pool } from "pg";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import { createMentionConversationTurns } from "../api/conversation-runtime.ts";
import { consoleOriginFrom, slackApiUrlFrom } from "../api/slack-config.ts";
import type {
  SlackAudienceCache,
  SlackInboundHandler,
  SlackNoticeSink,
} from "../wiring/chat-slack.ts";
import { releaseStartRefusalIn } from "../wiring/release-startable.ts";
import { slackApiOptions } from "../wiring/slack-api.ts";
import { slackRoleHome } from "../wiring/slack-home.ts";
import { wireSlackInbound } from "../wiring/slack-worker.ts";
import { wireInbox } from "../wiring/waits.ts";
import { slackCatalog } from "./catalog.ts";
import { slackSessionServices } from "./session-services.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export function slackSessionHandler(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Environment;
  logger: StructuredLogger;
  secretKey: SecretBox;
  leaseMs: number;
  notices: SlackNoticeSink;
  slackApiUrl?: string;
  /** What the Slack calls that take one send through. */
  fetch?: typeof fetch;
  inbox?: Pick<SurfaceInboundEventStore, "renew" | "followers">;
  /** What a stop word interrupts a running turn with. */
  interrupts?: Pick<ReturnType<typeof createInterruptService>, "interrupt">;
  /** The pass's catalog, already read. No timer reads it again. */
  catalog?: ReturnType<typeof slackCatalog>;
  /** Slack's answers about channels and people, kept across passes. */
  audienceCache?: SlackAudienceCache;
  /**
   * How long a reply of work going on waits for its judgment; null while its
   * setting cannot be read.
   */
  taskReplyWaitMs?: number | null;
  closeLinks?: boolean;
}): SlackInboundHandler {
  const { db, environment, logger, secretKey } = deps;
  const catalog = deps.catalog ?? slackCatalog(db, environment);
  const {
    authorization,
    sessions,
    channelMembers,
    guestPauses,
    channelGuests,
    codeChannels,
  } = slackSessionServices({ ...deps, catalog });

  const agentStore = createPostgresAgentStore(db);
  const secrets = createPostgresSecretStore(db, secretKey);
  const consoleOrigin = consoleOriginFrom(environment);
  const identities = createPostgresAgentIdentityStore(db);
  const bindings = createPostgresSurfaceBindingStore(db);
  const slackCalls = slackApiOptions({
    ...deps,
    apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(environment),
  });
  return wireSlackInbound({
    ...(deps.audienceCache === undefined
      ? {}
      : { audienceCache: deps.audienceCache }),
    ...slackCalls,
    secrets,
    consoleOrigin,
    inbox: deps.inbox ?? createPostgresSlackInboundEventStore(db),
    leaseMs: deps.leaseMs,
    authorization,
    identities,
    links: createPostgresLinkedAccountStore(db),
    bindings,
    members: createPostgresChannelMemberStore(db),
    // A member event reads that channel's list again, in this process.
    refill: (ref) => channelMembers.refill(ref),
    guestPause: { pauses: guestPauses, guests: channelGuests.settled },
    settings: {
      getSettings: (workspaceId, agentId) =>
        getSlackAppSettings(db, workspaceId, agentId),
    },
    sessionLinks: createPostgresSessionLinkStore(db),
    threadConversations: createPostgresThreadConversationReads(db),
    conversations: createPostgresConversationStore(db),
    buffer: createPostgresJudgmentBufferStore(db),
    boundReplies: createPostgresBoundReplyStore(db),
    codeChannels,
    botTalk: createPostgresBotTalkFacts(db),
    ...(deps.taskReplyWaitMs === undefined
      ? {}
      : { taskReplyWaitMs: deps.taskReplyWaitMs }),
    ...(deps.closeLinks === undefined ? {} : { closeLinks: deps.closeLinks }),
    mentionTurns: createMentionConversationTurns({
      slackGrant: createPostgresSlackAppStore(db, secretKey).findForAgent,
      calls: createConversationCalls({
        store: createPostgresConversationCalls(db, {
          mentionCarried: takeMentionCarried,
        }),
        catalog,
      }),
      queue: createPostgresConversationTurnQueue(db, secretKey),
      statuses: createPostgresMentionTurnStatuses(db),
      agents: agentStore,
      catalog,
      runtimeKinds: installedRuntimeKinds,
    }),
    sessions,
    stops: createSessionStop({
      authorization,
      fromThread: true,
      stops: createPostgresSessionStops(db),
      interrupts:
        deps.interrupts ??
        createInterruptService({
          authorization,
          store: createPostgresTurnInterrupts(db, { logger }),
        }),
    }),
    restarts: createPostgresSessionRestartStore(db),
    pending: wireInbox({ db, secretKey }, authorization).pendingRequests,
    agentDetails: agentStore,
    releaseRepositoryRefusal: async (workspaceId, releaseId) => {
      const release = await agentStore.findRelease(workspaceId, releaseId);
      return release === null || "unreadable" in release
        ? null
        : releaseStartRefusalIn(db, catalog, workspaceId, release);
    },
    notices: deps.notices,
    welcomeAgents: agentStore,
    welcomeApps: createPostgresSlackAppStore(db, secretKey),
    welcomeOutbox: createPostgresSlackOutboxStore(db),
    homeAgents: createPostgresSlackAppStore(db, secretKey),
    homeReaders: createPostgresSlackOutboxStore(db),
    home: slackRoleHome({
      db,
      authorization,
      sessions,
      channelMembers,
      slackCalls,
      secretKey,
      consoleOrigin,
      logger,
    }),
    emojiAsks: createPostgresSlackEmojiStore(db),
    introductions: createPostgresChannelIntroductionStore(db),
    cards: createPostgresSlackOutboxStore(db).cards,
    logger,
  });
}
