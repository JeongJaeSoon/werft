import {
  createDatabaseAgentAuthority,
  createPostgresConversationCalls,
  createPostgresConversationInputStore,
  createPostgresConversationStore,
  createPostgresConversationTurnListStore,
  createPostgresConversationTurnQueue,
  createPostgresDirectMessageReadStore,
  createPostgresFollowUpStore,
  createPostgresSessionRestartStore,
  createPostgresWaitListStore,
  rolloutOf,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentStore,
  type AuditThreadReader,
  type AuthorizationPolicy,
  type ConversationThreadReader,
  createAuditThreadPostTexts,
  createConversationCalls,
  createConversationFollowUpService,
  createConversationTurnListService,
  createDirectMessageReadService,
  createDirectMessageWriteService,
  createSessionRestartService,
  createThreadPostTexts,
  createWatchService,
  type EndingNoticeService,
  type SessionCatalog,
  type StoppedWaitService,
  type ThreadPostTexts,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { installedRuntimeKinds } from "./catalog-config.ts";
import { createWebInputConversationTurns } from "./conversation-runtime.ts";
import { registerConversationFollowUpRoutes } from "./routes/surface/conversation-follow-ups.ts";
import { registerConversationTurnRoutes } from "./routes/surface/conversation-turns.ts";
import { registerDirectMessageWriteRoutes } from "./routes/surface/direct-message-writes.ts";
import { registerDirectMessageRoutes } from "./routes/surface/direct-messages.ts";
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
  stoppedWaits: StoppedWaitService;
  endingNotices: EndingNoticeService;
}): (router: ApiRouter) => void {
  const { db, authorization, agents, catalog, stoppedWaits } = deps;
  const { postTexts, auditPostTexts } = deps.postTexts;
  const turnList = createConversationTurnListService({
    authorization,
    agents,
    store: createPostgresConversationTurnListStore(db),
    postTexts,
    auditPostTexts,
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
  const directMessages = createDirectMessageReadService({
    authorization,
    agents,
    catalog,
    runtimeKinds: installedRuntimeKinds,
    postTexts,
    store: dms,
  });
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
  const directMessageWrites = createDirectMessageWriteService({
    authorization,
    agents,
    usage: { usageOf },
    conversations: createPostgresConversationStore(db),
    dms,
    inputs: createPostgresConversationInputStore(db),
    turns: webTurns,
  });
  return (router) => {
    registerConversationTurnRoutes(router, turnList);
    registerConversationFollowUpRoutes(router, followUps);
    registerWatchRoutes(
      router,
      watches,
      stoppedWaits,
      restarts,
      deps.endingNotices,
    );
    registerDirectMessageRoutes(router, directMessages);
    registerDirectMessageWriteRoutes(router, directMessageWrites);
  };
}
