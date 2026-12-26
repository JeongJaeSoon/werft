import type {
  AgentIdentityStore,
  AgentStore,
  AuthorizationPolicy,
  BoundReplyStore,
  JudgmentBufferStore,
  LinkedAccountStore,
  MentionTurnRequest,
  MentionTurnStart,
  ReleaseStartRefusal,
  SessionLinkStore,
  SessionService,
  SessionStop,
  SurfaceAppLookup,
  SurfaceBindingLookup,
  SurfaceChannelLifecycle,
  SurfaceExternalShares,
  SurfaceInboundEventStore,
  SurfaceOutboxCards,
  ThreadSessionRouter,
} from "@werft-ai/platform";
import type { SlackAudience } from "./slack-audience.ts";
import type { BotTalkDeps } from "./slack-bot-talk.ts";
import type { SlackBotApi, SlackThreadApi } from "./slack-config-api.ts";
import type { SlackTrialConfig } from "./slack-fold-trial.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import type { QuestionReplyDeps } from "./slack-question-reply.ts";
import type { GitHubSetupUrls } from "./slack-start-refusals.ts";
import type { ThreadCommandDeps } from "./slack-thread-commands.ts";

export type SlackSessionHandlerDeps = BotTalkDeps & {
  inbox: Pick<SurfaceInboundEventStore, "renew" | "followers">;
  /** The lease each effect is held under, renewed just before it. */
  leaseMs: number;
  authorization: AuthorizationPolicy;
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingLookup &
    Pick<SurfaceChannelLifecycle, "channelKindChanged"> &
    Pick<SurfaceExternalShares, "unconfirmExternalShared">;
  /** Whether the agent waits for a mention in every channel in use. */
  settings: Pick<SurfaceAppLookup, "getSettings">;
  /** A turn's record, closed work and cut-off turn, as Slack names them. */
  sessionLinks: Pick<
    SessionLinkStore,
    | "closedSessions"
    | "closeUnlessPrivate"
    | "slackTurn"
    | "cutOffTurn"
    | "statusOf"
    | "setMuted"
  >;
  threadConversations: ThreadCommandDeps["threadConversations"];
  /** Who may ask that a thread's conversation be hidden. */
  hides: ThreadCommandDeps["hides"];
  outbox: Pick<SurfaceOutboxCards, "aiLabelFor">;
  /**
   * Which session a thread's message goes to, and where it is taken as its
   * topic's input.
   */
  threadSessions: ThreadSessionRouter;
  /** The agent's switch and the channel's state, for the judgment buffer. */
  buffer: JudgmentBufferStore;
  /** A bound thread's unmentioned replies once the rollout is on. */
  boundReplies: BoundReplyStore;
  /**
   * How long a reply of work going on waits for M1's judgment before the
   * work takes it anyway; null while unread (`slackTaskReplyWaitMs`).
   */
  taskReplyWaitMs?: number | null;
  /**
   * False when the thread of work that ended by itself keeps it
   * (`slack_close_links` off): a mention there is told so, not held.
   */
  closeLinks?: boolean;
  /**
   * Where a mention goes once the agent's rollout is on and the handling table
   * answers `m2`: a conversation turn, queued.
   */
  mentionTurns: {
    /** `queuing` runs between the turn's write and its queueing. */
    start(
      request: MentionTurnRequest,
      queuing: () => Promise<void>,
    ): Promise<MentionTurnStart>;
  };
  /** A mention resumes stopped work, a bare one goes on from a cut-off turn. */
  sessions: Pick<
    SessionService,
    "resumeSession" | "continueTurn" | "getSession"
  >;
  /** Stops a thread's work, or starts it over, when its requester asks. */
  stops: Pick<SessionStop, "stop" | "stoppedBefore" | "restart">;
  /** What a restart ended, for the thread's line of it. */
  restarts: ThreadCommandDeps["restarts"];
  /** Takes a reply as the answer to what the work asked. */
  pending: QuestionReplyDeps["pending"];
  /** The agent's active release, which a new thread's session runs. */
  agentDetails: Pick<AgentStore, "get" | "budgetZeroReader">;
  /**
   * Slack names no repository, so a session starts as `releaseStartable`
   * says; why it cannot, or null when it can.
   */
  releaseRepositoryRefusal(
    workspaceId: string,
    releaseId: string,
  ): Promise<ReleaseStartRefusal | null>;
  /** `threadReplies`: the replies a stop left unheard, read again. */
  slack: SlackBotApi & SlackThreadApi;
  /** Whether a channel's posts and a person's may be held at all. */
  audience: Pick<SlackAudience, "unheardReason" | "channelSharing">;
  /** The app's bot token from the secret store; null when it has none. */
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  notices: SlackNoticeSink;
  logger: SlackInboxLogger;
  /** The web page where a person links their Slack account. */
  connectUrl: string;
  /** For a link an admin is given; absent or null, the line goes without. */
  consoleOrigin?: string | null;
  /** The console's agent list, for a channel with no agent yet; "" for none. */
  agentsUrl: string;
  /** Where a connect card's button goes; absent for none. */
  githubSetupUrls?: GitHubSetupUrls;
  /** What one trial agent's own app is read and set with. */
  trialConfig?: SlackTrialConfig;
  newRequestId?: () => string;
};
