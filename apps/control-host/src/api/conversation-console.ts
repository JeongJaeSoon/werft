import {
  bookedDeletions,
  createChannelOwners,
  createDatabaseAgentAuthority,
  createPostgresConversationCalls,
  createPostgresConversationHiding,
  createPostgresConversationInputStore,
  createPostgresConversationStore,
  createPostgresConversationTurnListStore,
  createPostgresConversationTurnQueue,
  createPostgresDirectMessageReadStore,
  createPostgresDmTalkReadStore,
  createPostgresFollowUpStore,
  createPostgresJudgmentReviewStore,
  createPostgresMessageFiles,
  createPostgresSessionFleet,
  createPostgresSessionRestartStore,
  createPostgresSpokeFirstStore,
  createPostgresTeamTalkReadStore,
  createPostgresWaitListStore,
  createPostgresWebTaskDrafts,
  releasedDeletions,
  rolloutOf,
} from "@werft-ai/db";
import { createPostgresSystemNoticeStore } from "@werft-ai/db/system-notices";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AccountNoticeService,
  type AgentStore,
  type AuditThreadReader,
  type AuthorizationPolicy,
  type ConversationHidingService,
  type ConversationThreadReader,
  channelNameGate,
  conversationChannels,
  createAuditThreadPostTexts,
  createConversationCalls,
  createConversationFollowUpService,
  createConversationHidingService,
  createConversationTurnListService,
  createDirectMessageReadService,
  createDirectMessageWriteService,
  createJudgmentReviewService,
  createSessionRestartService,
  createSpokeFirstService,
  createSystemNoticeService,
  createTeamTalkService,
  createThreadPostTexts,
  createWatchService,
  type DirectMessageReadService,
  type DmMoves,
  type EndingNoticeService,
  type SessionCatalog,
  type SessionStartChannels,
  type StoppedWaitService,
  type ThreadPostTexts,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { installedRuntimeKinds } from "./catalog-config.ts";
import { createWebInputConversationTurns } from "./conversation-runtime.ts";
import { registerConversationFollowUpRoutes } from "./routes/surface/conversation-follow-ups.ts";
import { registerConversationHidingRoutes } from "./routes/surface/conversation-hiding.ts";
import { registerConversationTurnRoutes } from "./routes/surface/conversation-turns.ts";
import { registerDirectMessageWriteRoutes } from "./routes/surface/direct-message-writes.ts";
import { registerDirectMessageRoutes } from "./routes/surface/direct-messages.ts";
import { registerSlackJudgmentRoutes } from "./routes/surface/slack-judgments.ts";
import { registerSpokeFirstRoutes } from "./routes/surface/spoke-first.ts";
import { registerSystemNoticeRoutes } from "./routes/surface/system-notices.ts";
import { registerTeamTalkRoutes } from "./routes/surface/team-talk.ts";
import { registerWatchRoutes } from "./routes/surface/watches.ts";

/** Chat posts' texts for the usual screens, and for an audit read apart. */
export interface ConsolePostTexts {
  readonly postTexts: ThreadPostTexts;
  readonly auditPostTexts: ThreadPostTexts;
}

export function consolePostTexts(deps: {
  threads: ConversationThreadReader;
  auditThreads: AuditThreadReader;
  logger: StructuredLogger;
}): ConsolePostTexts {
  const { threads, auditThreads, logger } = deps;
  return {
    postTexts: createThreadPostTexts({ threads, logger }),
    auditPostTexts: createAuditThreadPostTexts({
      threads: auditThreads,
      logger,
    }),
  };
}

/** The console's routes on an agent's conversations, a person's own DMs among them. */
export function conversationConsoleRoutes(deps: {
  db: Parameters<typeof createPostgresConversationTurnListStore>[0];
  /** Seals a queued turn's input, as the runtime's queue reads it. */
  secretKey: Parameters<typeof createPostgresConversationTurnQueue>[1];
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  postTexts: ConsolePostTexts;
  startChannels: SessionStartChannels;
  stoppedWaits: StoppedWaitService;
  endingNotices: EndingNoticeService;
  accountNotices: AccountNoticeService;
  deletionRecords: Parameters<typeof createPostgresConversationHiding>[1];
  /** Tells whether an owner is in one, as it is deleted. */
  channelMembers: Parameters<typeof createChannelOwners>[1];
  moves: DmMoves;
}): {
  register: (router: ApiRouter) => void;
  deletions: {
    /** For the notice to a new primary owner. */
    bookedDeletions: (
      workspaceId: string,
    ) => ReturnType<typeof bookedDeletions>;
    /** For the notice to the primary owner of those let go. */
    releasedDeletions: (
      workspaceId: string,
      since: Date,
    ) => ReturnType<typeof releasedDeletions>;
  };
  talks: {
    /** Whose one-to-one conversation it is, for what else is shown there. */
    directMessages: Pick<DirectMessageReadService, "readTopic">;
    hiding: Pick<ConversationHidingService, "sessionsSeen">;
  };
} {
  const { db, authorization, agents, catalog, stoppedWaits } = deps;
  const { postTexts, auditPostTexts } = deps.postTexts;
  const hiding = createConversationHidingService({
    authorization,
    store: createPostgresConversationHiding(
      db,
      deps.deletionRecords,
      createChannelOwners(db, deps.channelMembers),
    ),
    channels: deps.startChannels,
  });
  const judgments = createJudgmentReviewService({
    authorization,
    store: createPostgresJudgmentReviewStore(db),
  });
  const spokeFirst = createSpokeFirstService({
    authorization,
    store: createPostgresSpokeFirstStore(db),
  });
  const turnList = createConversationTurnListService({
    authorization,
    agents,
    store: createPostgresConversationTurnListStore(db),
    postTexts,
    auditPostTexts,
    channels: conversationChannels(deps.startChannels),
  });
  const followUps = createConversationFollowUpService({
    authorization,
    agents,
    store: createPostgresFollowUpStore(db),
  });
  const watches = createWatchService({
    authorization,
    followUps,
    waits: createPostgresWaitListStore(db),
  });
  const restarts = createSessionRestartService({
    authorization,
    restarts: createPostgresSessionRestartStore(db),
  });
  const dms = createPostgresDirectMessageReadStore(db);
  const talkReads = {
    authorization,
    agents,
    catalog,
    runtimeKinds: installedRuntimeKinds,
    postTexts,
    store: dms,
    talks: createPostgresDmTalkReadStore(db),
    channelNames: channelNameGate(deps.startChannels),
  };
  const directMessages = createDirectMessageReadService(talkReads);
  // A message's first try starts here; the Slack role's pass ends it and
  // writes its next tries.
  const webTurns = createWebInputConversationTurns({
    calls: createConversationCalls({
      store: createPostgresConversationCalls(db),
      catalog,
    }),
    queue: createPostgresConversationTurnQueue(db, deps.secretKey),
    agents,
    rollouts: { rolloutOf: (place) => rolloutOf(db, place) },
    catalog,
    runtimeKinds: installedRuntimeKinds,
  });
  const { usageOf } = createDatabaseAgentAuthority(db);
  const talkWrites = {
    conversations: createPostgresConversationStore(db),
    inputs: createPostgresConversationInputStore(db),
    files: createPostgresMessageFiles(db),
    turns: webTurns,
    drafts: createPostgresWebTaskDrafts(db, deps.secretKey),
  };
  const directMessageWrites = createDirectMessageWriteService({
    ...talkWrites,
    authorization,
    agents,
    usage: { usageOf },
    dms,
    moves: deps.moves,
  });
  const teamTalk = createTeamTalkService({
    ...talkReads,
    ...talkWrites,
    channels: conversationChannels(deps.startChannels),
    fleet: createPostgresSessionFleet(db),
    teamTalks: createPostgresTeamTalkReadStore(db),
  });
  const systemNotices = createSystemNoticeService({
    authorization,
    notices: createPostgresSystemNoticeStore(db),
  });
  return {
    talks: { directMessages, hiding },
    deletions: {
      bookedDeletions: (workspaceId) => bookedDeletions(db, workspaceId),
      releasedDeletions: (workspaceId, since) =>
        releasedDeletions(db, workspaceId, since),
    },
    register(router) {
      registerConversationTurnRoutes(router, turnList);
      registerConversationFollowUpRoutes(router, followUps);
      registerConversationHidingRoutes(router, hiding);
      registerSlackJudgmentRoutes(router, judgments);
      registerSpokeFirstRoutes(router, spokeFirst);
      registerWatchRoutes(
        router,
        watches,
        stoppedWaits,
        restarts,
        deps.endingNotices,
        deps.accountNotices,
      );
      registerDirectMessageRoutes(router, directMessages);
      registerDirectMessageWriteRoutes(router, directMessageWrites);
      registerTeamTalkRoutes(router, teamTalk);
      registerSystemNoticeRoutes(router, systemNotices);
    },
  };
}
