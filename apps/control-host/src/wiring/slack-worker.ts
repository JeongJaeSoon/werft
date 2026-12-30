// The Slack role's chat adapters: the inbound handler chain and the outbound
// delivery. The role's drain loop and its stores stay in slack/main.ts.
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentIdentityStore,
  type BoundReplyStore,
  type ChannelMemberStore,
  type CodeChannelStore,
  type ConversationStore,
  createThreadSessionRouter,
  type JudgmentBufferStore,
  type SessionLinkStore,
  type SessionService,
  type SurfaceBindingStore,
  type SurfaceCardSettleStore,
  type SurfacePostedWords,
} from "@werft-ai/platform";
import {
  type CodeChannelGate,
  createRowDelivery,
  createSlackAppHomeHandler,
  createSlackAudience,
  createSlackBotApi,
  createSlackChannelConversionHandler,
  createSlackChannelLifecycleHandler,
  createSlackChannelSharingHandler,
  createSlackCodeChannelEvents,
  createSlackCodeChannelInput,
  createSlackGuestPauseHandler,
  createSlackMemberCacheInvalidator,
  createSlackMemberJoinedHandler,
  createSlackMemberLeftHandler,
  createSlackPostFoot,
  createSlackReactionHandler,
  createSlackSessionHandler,
  createSlackSessionStoppedHandler,
  createSlackWelcome,
  type SlackAudienceCache,
  type SlackChannelRef,
  type SlackInboundHandler,
  type SlackNoticeSink,
  slackBotToken,
} from "./chat-slack.ts";
import {
  type Param,
  slackAgentSettingsUrl,
  slackAgentsUrl,
  slackConnectUrl,
  slackGitHubSetupUrls,
} from "./slack-shared.ts";

/** The Slack client's address, and what sends to it when the role gives one. */
function slackBotApi(deps: { apiUrl: string; fetch?: typeof fetch }) {
  return createSlackBotApi(
    deps.fetch === undefined
      ? { apiUrl: deps.apiUrl }
      : { apiUrl: deps.apiUrl, fetch: deps.fetch },
  );
}

export interface SlackInboundDeps {
  apiUrl: string;
  /** What the handler's Slack calls send through; the global fetch when unset. */
  fetch?: typeof fetch;
  secrets: Parameters<typeof slackBotToken>[0];
  consoleOrigin: string | null;
  leaseMs: number;
  notices: SlackNoticeSink;
  inbox: Param<typeof createSlackSessionHandler>["inbox"];
  authorization: Param<typeof createSlackSessionHandler>["authorization"];
  identities: AgentIdentityStore;
  links: Param<typeof createSlackSessionHandler>["links"];
  bindings: SurfaceBindingStore;
  members: Pick<ChannelMemberStore, "forget">;
  refill?: (ref: SlackChannelRef) => void;
  /** A guest's pause of a channel's agent account, on its member events. */
  guestPause?: Omit<
    Param<typeof createSlackGuestPauseHandler>,
    "agents" | "logger" | "next"
  >;
  cards: Pick<SurfaceCardSettleStore, "markChoiceCardsDueIn"> | undefined;
  settings: Param<typeof createSlackSessionHandler>["settings"];
  sessionLinks: SessionLinkStore;
  conversations: ConversationStore;
  sessions: Pick<
    SessionService,
    | "createSession"
    | "appendMessage"
    | "resumeSession"
    | "continueTurn"
    | "getSession"
  >;
  threadConversations: Param<
    typeof createSlackSessionHandler
  >["threadConversations"];
  hides: Param<typeof createSlackSessionHandler>["hides"];
  stops: Param<typeof createSlackSessionHandler>["stops"] &
    Param<typeof createSlackCodeChannelEvents>["stops"];
  restarts: Param<typeof createSlackSessionHandler>["restarts"];
  pending: Param<typeof createSlackSessionHandler>["pending"];
  botTalk: Param<typeof createSlackSessionHandler>["botTalk"];
  agentDetails: Param<typeof createSlackSessionHandler>["agentDetails"];
  releaseRepositoryRefusal: Param<
    typeof createSlackSessionHandler
  >["releaseRepositoryRefusal"];
  welcomeAgents: Param<typeof createSlackWelcome>["agents"];
  welcomeApps: Param<typeof createSlackWelcome>["apps"];
  welcomeOutbox: Param<typeof createSlackWelcome>["outbox"];
  homeAgents: Param<typeof createSlackAppHomeHandler>["apps"];
  homeReaders: Param<typeof createSlackAppHomeHandler>["readers"];
  home: Param<typeof createSlackAppHomeHandler>["home"];
  introductions: Param<typeof createSlackMemberJoinedHandler>["introductions"];
  emojiAsks: Param<typeof createSlackReactionHandler>["asks"];
  buffer: JudgmentBufferStore;
  boundReplies: BoundReplyStore;
  codeChannels: { store: CodeChannelStore; gate: CodeChannelGate };
  /**
   * How long a reply of work going on waits for its judgment; null while its
   * setting cannot be read.
   */
  taskReplyWaitMs?: number | null;
  closeLinks?: boolean;
  mentionTurns: Param<typeof createSlackSessionHandler>["mentionTurns"];
  /** Slack's answers about channels and people, kept across passes. */
  audienceCache?: SlackAudienceCache;
  logger: StructuredLogger;
}

/**
 * What a code channel's events are heard as goes first and wraps the channel
 * sharing handler, which wraps the member-cache void, which wraps the
 * guest pause (when given), which wraps the channel conversion handler,
 * which wraps
 * the channel lifecycle handler, which wraps the
 * left-handler, which wraps the joined-handler, which wraps the Home tab
 * handler, which wraps the stop button's, which wraps the emoji's, which wraps
 * what keeps a thread's words from work that left it, which wraps the session
 * handler.
 */
export function wireSlackInbound(deps: SlackInboundDeps): SlackInboundHandler {
  const { secrets } = deps;
  const botToken = (workspaceId: string, slackAppId: string) =>
    slackBotToken(secrets, workspaceId, slackAppId);
  const slackApi = slackBotApi(deps);
  const audience = createSlackAudience({
    slack: slackApi,
    bindings: deps.bindings,
    logger: deps.logger,
    ...(deps.audienceCache === undefined ? {} : { cache: deps.audienceCache }),
  });
  const threadSessions = createThreadSessionRouter({
    links: deps.sessionLinks,
    sessions: deps.sessions,
    conversations: deps.conversations,
  });
  const sessionHandler = createSlackSessionHandler({
    inbox: deps.inbox,
    leaseMs: deps.leaseMs,
    authorization: deps.authorization,
    agents: deps.identities,
    links: deps.links,
    bindings: deps.bindings,
    settings: deps.settings,
    sessionLinks: deps.sessionLinks,
    threadConversations: deps.threadConversations,
    hides: deps.hides,
    threadSessions,
    buffer: deps.buffer,
    boundReplies: deps.boundReplies,
    botTalk: deps.botTalk,
    ...(deps.taskReplyWaitMs === undefined
      ? {}
      : { taskReplyWaitMs: deps.taskReplyWaitMs }),
    ...(deps.closeLinks === undefined ? {} : { closeLinks: deps.closeLinks }),
    mentionTurns: deps.mentionTurns,
    audience,
    sessions: deps.sessions,
    stops: deps.stops,
    restarts: deps.restarts,
    pending: deps.pending,
    agentDetails: deps.agentDetails,
    releaseRepositoryRefusal: deps.releaseRepositoryRefusal,
    slack: slackApi,
    botToken,
    notices: deps.notices,
    logger: deps.logger,
    connectUrl: slackConnectUrl(deps.consoleOrigin),
    consoleOrigin: deps.consoleOrigin,
    agentsUrl: slackAgentsUrl(deps.consoleOrigin),
    githubSetupUrls: slackGitHubSetupUrls(deps.consoleOrigin),
  });
  const memberJoined = createSlackMemberJoinedHandler({
    agents: deps.identities,
    bindings: deps.bindings,
    welcome: createSlackWelcome({
      agents: deps.welcomeAgents,
      bindings: deps.bindings,
      apps: deps.welcomeApps,
      outbox: deps.welcomeOutbox,
      join: null,
      guests: null,
      logger: deps.logger,
    }),
    introductions: deps.introductions,
    slack: slackApi,
    botToken,
    next: createSlackAppHomeHandler({
      agents: deps.identities,
      apps: deps.homeAgents,
      bindings: deps.bindings,
      links: deps.links,
      readers: deps.homeReaders,
      home: deps.home,
      slack: slackApi,
      botToken,
      settingsUrl: (agentId) =>
        slackAgentSettingsUrl(deps.consoleOrigin, agentId),
      connectUrl: slackConnectUrl(deps.consoleOrigin),
      logger: deps.logger,
      next: createSlackSessionStoppedHandler({
        authorization: deps.authorization,
        agents: deps.identities,
        links: deps.links,
        bindings: deps.bindings,
        threadSessions,
        stops: deps.stops,
        notices: deps.notices,
        slack: slackApi,
        botToken,
        connectUrl: slackConnectUrl(deps.consoleOrigin),
        logger: deps.logger,
        next: createSlackReactionHandler({
          agents: deps.identities,
          bindings: deps.bindings,
          asks: deps.emojiAsks,
          audience,
          readers: deps.homeReaders,
          notices: deps.notices,
          outbox: deps.welcomeOutbox,
          slack: slackApi,
          botToken,
          logger: deps.logger,
          next: createSlackCodeChannelInput({
            codeChannels: deps.codeChannels.store,
            gate: deps.codeChannels.gate,
            agents: deps.identities,
            notices: deps.notices,
            logger: deps.logger,
            next: sessionHandler,
          }),
        }),
      }),
    }),
  });
  const conversion = createSlackChannelConversionHandler({
    agents: deps.identities,
    bindings: deps.bindings,
    logger: deps.logger,
    slack: slackApi,
    botToken,
    next: createSlackChannelLifecycleHandler({
      agents: deps.identities,
      bindings: deps.bindings,
      conversations: deps.conversations,
      next: createSlackMemberLeftHandler({
        agents: deps.identities,
        bindings: deps.bindings,
        next: memberJoined,
      }),
    }),
  });
  const chain = createSlackMemberCacheInvalidator({
    agents: deps.identities,
    members: deps.members,
    ...(deps.refill === undefined ? {} : { refill: deps.refill }),
    ...(deps.cards === undefined ? {} : { cards: deps.cards }),
    next:
      deps.guestPause === undefined
        ? conversion
        : createSlackGuestPauseHandler({
            ...deps.guestPause,
            agents: deps.identities,
            logger: deps.logger,
            next: conversion,
          }),
  });
  return createSlackCodeChannelEvents({
    authorization: deps.authorization,
    codeChannels: deps.codeChannels.store,
    agents: deps.identities,
    links: deps.links,
    bindings: deps.bindings,
    stops: deps.stops,
    notices: deps.notices,
    slack: slackApi,
    botToken,
    connectUrl: slackConnectUrl(deps.consoleOrigin),
    logger: deps.logger,
    next: createSlackChannelSharingHandler({
      agents: deps.identities,
      audience,
      bindings: deps.bindings,
      botToken,
      next: chain,
    }),
  });
}

export interface SlackOutboundDeps {
  /** Reads what the line under an agent's post says. */
  posts: Param<typeof createSlackPostFoot>["posts"];
  /** Keeps what a post shows, before it goes. */
  words: SurfacePostedWords;
  apiUrl: string;
  /** What the delivery's Slack calls send through; the global fetch when unset. */
  fetch?: typeof fetch;
  secrets: Parameters<typeof slackBotToken>[0];
  consoleOrigin: string | null;
  logger: NonNullable<Param<typeof createRowDelivery>["logger"]>;
}

export interface SlackOutbound {
  api: ReturnType<typeof createSlackBotApi>;
  botToken: (workspaceId: string, slackAppId: string) => Promise<string | null>;
  delivery: ReturnType<typeof createRowDelivery>;
  foot: ReturnType<typeof createSlackPostFoot>;
}

export function wireSlackOutbound(deps: SlackOutboundDeps): SlackOutbound {
  const api = slackBotApi(deps);
  const botToken = (workspaceId: string, slackAppId: string) =>
    slackBotToken(deps.secrets, workspaceId, slackAppId);
  const { posts, logger } = deps;
  const foot = createSlackPostFoot({
    posts,
    slack: api,
    consoleOrigin: deps.consoleOrigin,
    logger,
  });
  return {
    api,
    botToken,
    foot,
    delivery: createRowDelivery({
      slack: api,
      logger,
      words: deps.words,
      foot,
      botToken,
      consoleOrigin: deps.consoleOrigin,
    }),
  };
}
