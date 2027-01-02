// The API role's Slack chat adapters, built in the stages the role needs them:
// the platform services between the stages take the earlier stage's output.
// Every adapter is created exactly once, and a stage runs after the stages
// whose output it takes. The stores a stage takes are already built when it
// runs, the outbox store included: constructing that store only closes over
// the database handle, so where it is built changes nothing observable.
import { SLACK_BINDING_LIST_LIMIT } from "@werft-ai/contracts";
import {
  agentNameOf,
  createPostgresAccessEnds,
  createPostgresAgentStore,
  createPostgresBoundReplyStore,
  createPostgresChannelIntroductionStore,
  createPostgresChannelMemberStore,
  createPostgresCodeChannelStore,
  createPostgresLinkedAccountStore,
  createPostgresMcpAccountAskStore,
  createPostgresMemberNoticeStore,
  createPostgresSessionLinkStore,
  createPostgresSessionPlaceChannels,
  createPostgresSessionStops,
  createPostgresSessionToolsStore,
  createPostgresSlackAppStore,
  createPostgresSlackEmojiStore,
  createPostgresSlackFinishTells,
  createPostgresSlackHomePlaces,
  createPostgresSlackInboundEventStore,
  createPostgresSlackInstallStore,
  createPostgresSlackOutboxStore,
  createPostgresSlackPeopleKindStore,
  createPostgresSlackSourceMarkStore,
  createPostgresTaskCloses,
  createPostgresTaskProposalStore,
  createPostgresThreadPersonalSessionStore,
  createPostgresUnjoinedBindings,
  type Database,
} from "@werft-ai/db";
import {
  currentSpanContext,
  formatTraceparent,
  type StructuredLogger,
} from "@werft-ai/observability";
import {
  type AccessEnds,
  type AgentIdentityStore,
  type AgentStore,
  type AuditThreadReader,
  type ChannelGuestsReadable,
  type ChannelMemberStore,
  type ChannelSharingReadable,
  type ConversationThreadReader,
  channelNameGate,
  createSessionStop,
  createSessionToolsGate,
  createSurfaceBindingService,
  createTaskClose,
  createTaskProposalListService,
  type DeletionRecords,
  type RoutineThreadFinder,
  resolveAgentRelease,
  type SecretBox,
  type SecretStore,
  type SessionCatalogView,
  type SessionPlaceObserver,
  type SessionPlaceReaders,
  type SessionService,
  SessionServiceError,
  type SessionStartChannels,
  type SessionToolsGate,
  type SurfaceAppApprovalStore,
  type SurfaceAppStore,
  type SurfaceBindingReads,
  type SurfaceBindingStore,
  type SurfaceGuestPauseStore,
  type SurfaceInstallStore,
  type SurfaceMemberCheckStore,
  type ThreadFileReader,
  type ViewNoteSeals,
} from "@werft-ai/platform";
import type { ApiRouter } from "../api/app.ts";
import {
  type ConsolePostTexts,
  consolePostTexts,
} from "../api/conversation-console.ts";
import { registerTaskProposalStartRoutes } from "../api/routes/surface/task-proposal-start.ts";
import type { wireAuthorization } from "./authorization.ts";
import {
  agentSlackBotToken,
  type ChannelGuests,
  composeSlackFinalize,
  createSlackAppApprovalService,
  createSlackAppService,
  createSlackArchivedCheck,
  createSlackAudience,
  createSlackAudienceCache,
  createSlackAuditThreadReader,
  createSlackBotApi,
  createSlackChannelGuests,
  createSlackChannelJoiner,
  createSlackChannelKinds,
  createSlackChannelMembers,
  createSlackChannelSearchService,
  createSlackChannelSharingReader,
  createSlackConfigApi,
  createSlackConfigTokens,
  createSlackEventsFinalize,
  createSlackEventsService,
  createSlackInstallService,
  createSlackInteractionService,
  createSlackLastNotice,
  createSlackLinkAppService,
  createSlackPressAnswer,
  createSlackRoutineThreadFinder,
  createSlackSecretService,
  createSlackSessionPlaceObserver,
  createSlackSigningSecrets,
  type createSlackStartChannels,
  createSlackSystemAppApi,
  createSlackThreadFiles,
  createSlackThreadReader,
  createSlackTokenRevoked,
  createSlackWelcome,
  type SlackChannelMembers,
  type SlackGuestQuestion,
  type SlackLastNotice,
  slackBotToken,
  slackPublicUrlsOf,
  withEditedText,
} from "./chat-slack.ts";
import { releaseStartableIn } from "./release-startable.ts";
import { wireOwnAccountWork } from "./slack-account-asks.ts";
import { slackAddressAsker } from "./slack-address-ask.ts";
import { slackDockerBlocker } from "./slack-docker-block.ts";
import { slackHandoffViewer } from "./slack-handoff-view.ts";
import { slackHome } from "./slack-home.ts";
import { slackListenChanger } from "./slack-listen-change.ts";
import {
  consoleTaskProposalStart,
  slackTaskProposalStarter,
} from "./slack-proposal-start.ts";
import { slackRoutineCardPresser } from "./slack-routine-card.ts";
import { slackRoutinePauser } from "./slack-routine-pause.ts";
import { slackRoutineProposalStarter } from "./slack-routine-proposal-start.ts";
import { slackRunContinuer } from "./slack-run-continue.ts";
import { type Param, slackConnectUrl } from "./slack-shared.ts";
import { slackStartChannels } from "./slack-start-channels.ts";
import { slackWaitRearmer } from "./slack-wait-rearm.ts";
import { slackWaitTurner } from "./slack-wait-turn-off.ts";
import { slackPausedWorkContinuer } from "./slack-work-continue.ts";

/**
 * Makes a secret store on each call, as the role did at every use: the stores
 * hold no state, but how many are made stays what it was.
 */
export type SecretStoreSource = () => SecretStore;

/** Where the Slack Web API is, and what sends to it when the role gives one. */
export function slackApiOptions(deps: {
  apiUrl: string;
  fetch?: typeof fetch;
}): { apiUrl: string; fetch?: typeof fetch } {
  return deps.fetch === undefined
    ? { apiUrl: deps.apiUrl }
    : { apiUrl: deps.apiUrl, fetch: deps.fetch };
}

export interface SlackBotStageDeps {
  db: Database;
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
  bindings: SurfaceBindingStore;
  agents: Param<typeof createSlackWelcome>["agents"];
  outbox: Param<typeof createSlackWelcome>["outbox"];
  members: Param<typeof createSlackStartChannels>["members"];
  logger: StructuredLogger;
}

export interface SlackBotStage {
  api: ReturnType<typeof createSlackBotApi>;
  /** What the bindings ask Slack of a channel. */
  channelCalls: {
    join: ReturnType<typeof createSlackChannelJoiner>;
    archived: ReturnType<typeof createSlackArchivedCheck>;
  };
  welcome: ReturnType<typeof createSlackWelcome>;
  /** The channel a session or turn started in, named for who is looking. */
  startChannels: ReturnType<typeof slackStartChannels>;
  /**
   * One per process: a turn's read tools and the console's DM reads share it;
   * a routine made in a thread asks it whether the thread is there.
   */
  threads: ConversationThreadReader & RoutineThreadFinder;
  /** The console's reads of Slack posts; only its audit half reads everyone's. */
  postTexts: ConsolePostTexts;
}

export function wireSlackBot(deps: SlackBotStageDeps): SlackBotStage {
  const { appStore, secrets } = deps;
  const api = createSlackBotApi(slackApiOptions(deps));
  const botToken = (workspaceId: string, agentId: string) =>
    agentSlackBotToken(
      { apps: appStore, secrets: secrets() },
      workspaceId,
      agentId,
    );
  const join = createSlackChannelJoiner({
    bindings: deps.bindings,
    slack: api,
    botToken,
  });
  const welcome = createSlackWelcome({
    agents: deps.agents,
    bindings: deps.bindings,
    apps: appStore,
    outbox: deps.outbox,
    join,
    guests: null,
    logger: deps.logger,
  });
  const threads = {
    ...wireSlackThreadReader(deps),
    ...wireSlackRoutineThreads({ api, appStore, secrets }),
  };
  return {
    api,
    channelCalls: {
      join,
      archived: createSlackArchivedCheck({ slack: api, botToken }),
    },
    welcome,
    startChannels: slackStartChannels({ ...deps, api }),
    threads,
    postTexts: consolePostTexts({
      threads,
      auditThreads: wireSlackAuditThreadReader(deps),
      logger: deps.logger,
    }),
  };
}

/**
 * Whether a person is a member of a channel now, for the policy's private
 * channel decisions; its own bot API, as no stage needs to come first.
 */
export function wireSlackChannelMembers(deps: {
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
  store: ChannelMemberStore;
  storeForOneRead?: () => ChannelMemberStore;
  checks?: SurfaceMemberCheckStore;
  logger: StructuredLogger;
  storageUnavailable?: (error: unknown) => boolean;
}): SlackChannelMembers {
  return createSlackChannelMembers({
    store: deps.store,
    ...(deps.storeForOneRead && { storeForOneRead: deps.storeForOneRead }),
    ...(deps.checks === undefined ? {} : { checks: deps.checks }),
    ...(deps.storageUnavailable === undefined
      ? {}
      : { storageUnavailable: deps.storageUnavailable }),
    slack: createSlackBotApi(slackApiOptions(deps)),
    botToken: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps: deps.appStore, secrets: deps.secrets() },
        workspaceId,
        agentId,
      ),
    logger: deps.logger,
  });
}

type ChannelGuestsDeps = {
  db: Database;
  /** The role's own member reader, which fills a channel's list. */
  members: Pick<SlackChannelMembers, "fill">;
  logger: Pick<StructuredLogger, "warn">;
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
  storageUnavailable?: (error: unknown) => boolean;
};

/** Whether a guest is in a channel, asked of Slack with the agent's own app. */
export const wireSlackChannelGuests = (deps: ChannelGuestsDeps) =>
  createSlackChannelGuests({
    members: createPostgresChannelMemberStore(deps.db),
    fillMembers: (ref) => deps.members.fill(ref),
    people: createPostgresSlackPeopleKindStore(deps.db),
    slack: createSlackBotApi(slackApiOptions(deps)),
    botToken: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps: deps.appStore, secrets: deps.secrets() },
        workspaceId,
        agentId,
      ),
    logger: deps.logger,
    ...(deps.storageUnavailable === undefined
      ? {}
      : { storageUnavailable: deps.storageUnavailable }),
  });

const GUESTS_WAIT_MS = 5_000;

/**
 * `wireSlackChannelGuests`, waiting a few seconds for whichever of the
 * channel's members and the install's people is being read.
 */
export function wireSettledChannelGuests(
  deps: ChannelGuestsDeps & { installOf: SurfaceGuestPauseStore["installOf"] },
): ChannelGuestsReadable & {
  settled(question: SlackGuestQuestion): Promise<ChannelGuests>;
} {
  const guests = wireSlackChannelGuests(deps);
  const settled = (question: SlackGuestQuestion) =>
    guests.guestsWithin(question, GUESTS_WAIT_MS);
  return {
    settled,
    async guestsIn(workspaceId, agentId, channelId) {
      const install = await deps.installOf(workspaceId, agentId);
      return install === null
        ? "unknown"
        : settled({ workspaceId, agentId, channelId, ...install });
    },
  };
}

/**
 * Asks Slack, with the agent's own app, whether another organization shares
 * the channels a session's answers land in: for every turn the session takes
 * and for connected tools (`tools`) once that word has grown old; and whether
 * a guest is in them, which `settle` waits for.
 */
export function wireSlackSessionPlace(
  deps: ChannelGuestsDeps & {
    bindings: Pick<
      SurfaceBindingStore,
      "recordExternalShared" | "unconfirmExternalShared"
    >;
  },
): SessionPlaceObserver & SessionPlaceReaders & { tools: SessionToolsGate } {
  const place = createSlackSessionPlaceObserver({
    channels: createPostgresSessionPlaceChannels(deps.db),
    sharing: createSlackChannelSharingReader({
      apps: deps.appStore,
      secrets: deps.secrets(),
      slack: createSlackBotApi(slackApiOptions(deps)),
      bindings: deps.bindings,
    }),
    bindings: deps.bindings,
    guests: wireSlackChannelGuests(deps),
  });
  return {
    ...place,
    tools: createSessionToolsGate({
      placeOf: createPostgresSessionToolsStore(deps.db).placeOf,
      observePlace: place,
    }),
  };
}

/**
 * Why an attempt may not clone, fetch or read GitHub's packages. One bringing
 * a session's folder back may clone and fetch, of the repositories the session
 * holds and may still reach: its channel's switches alone do not count then.
 */
export const attemptToolsRefusal =
  (db: Database, tools: SessionToolsGate) =>
  async (
    attempt: { sessionId: string; attemptId: string },
    asks: "repository" | "packages",
  ) =>
    asks === "repository" &&
    (await createPostgresSessionToolsStore(db).attemptRestores(attempt))
      ? null
      : (await tools({ sessionId: attempt.sessionId })).refused;

type ThreadReaderDeps = {
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
  bindings: Pick<SurfaceBindingStore, "recordExternalShared">;
  logger: StructuredLogger;
};

/**
 * A conversation turn's thread reads, with their own bot API and audience:
 * whether the channel is shared, and who may be heard, as the slack role
 * judges it for the judgment buffer.
 */
export const wireSlackThreadReader = (
  deps: ThreadReaderDeps,
): ConversationThreadReader => createSlackThreadReader(threadReads(deps));

/** The files of a session's thread, heard of whom its posts are. */
export const wireSlackThreadFiles = (
  deps: ThreadReaderDeps,
): ThreadFileReader => createSlackThreadFiles(threadReads(deps));

/** An audit read's thread reads, which share nothing with a turn's. */
export const wireSlackAuditThreadReader = (
  deps: ThreadReaderDeps,
): AuditThreadReader => createSlackAuditThreadReader(threadReads(deps));

function threadReads(
  deps: ThreadReaderDeps,
): Param<typeof createSlackThreadReader> &
  Param<typeof createSlackAuditThreadReader> {
  const slack = createSlackBotApi(slackApiOptions(deps));
  return {
    slack,
    audience: createSlackAudience({
      slack,
      bindings: deps.bindings,
      logger: deps.logger,
      cache: createSlackAudienceCache(),
    }),
    botToken: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps: deps.appStore, secrets: deps.secrets() },
        workspaceId,
        agentId,
      ),
    logger: deps.logger,
  };
}

/** Whether the thread a routine is made in is one of its channel, asked of Slack. */
function wireSlackRoutineThreads(deps: {
  api: Pick<SlackBotStage["api"], "threadReplies">;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
}): RoutineThreadFinder {
  return createSlackRoutineThreadFinder({
    slack: deps.api,
    botToken: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps: deps.appStore, secrets: deps.secrets() },
        workspaceId,
        agentId,
      ),
  });
}

/**
 * The same ask for a routine's runs, before each scheduled time opens one;
 * its own bot API, as no stage needs to come first.
 */
export function wireSlackRoutineThreadFinder(deps: {
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
}): RoutineThreadFinder {
  return wireSlackRoutineThreads({
    api: createSlackBotApi(slackApiOptions(deps)),
    appStore: deps.appStore,
    secrets: deps.secrets,
  });
}

export interface SlackChannelsStageDeps {
  api: SlackBotStage["api"];
  appStore: SlackBotStageDeps["appStore"];
  secrets: SlackBotStageDeps["secrets"];
  identities: AgentIdentityStore;
  installs: SurfaceInstallStore;
  bindings: Pick<SurfaceBindingStore, "recordExternalShared">;
  logger: Pick<StructuredLogger, "warn">;
}

export interface SlackChannelsStage {
  /** A Slack call answered `token_revoked` with no uninstall event sent. */
  tokenRevoked: ReturnType<typeof createSlackTokenRevoked>;
  channelKinds: ReturnType<typeof createSlackChannelKinds> &
    ReturnType<typeof createSlackChannelSharingReader>;
}

export function wireSlackChannels(
  deps: SlackChannelsStageDeps,
): SlackChannelsStage {
  const tokenRevoked = createSlackTokenRevoked({
    identities: deps.identities,
    installs: deps.installs,
    secrets: deps.secrets(),
    onError: (error) =>
      deps.logger.warn("Slack token_revoked could not revoke the install", {
        error,
      }),
  });
  return {
    tokenRevoked,
    channelKinds: {
      ...createSlackChannelKinds({
        apps: deps.appStore,
        secrets: deps.secrets(),
        slack: deps.api,
        tokenRevoked,
      }),
      ...createSlackChannelSharingReader({
        apps: deps.appStore,
        secrets: deps.secrets(),
        slack: deps.api,
        bindings: deps.bindings,
      }),
    },
  };
}

export interface SlackConfigStageDeps {
  apiUrl: string;
  fetch?: typeof fetch;
  tokenStore: Param<typeof createSlackConfigTokens>["store"];
}

export interface SlackConfigStage {
  api: ReturnType<typeof createSlackConfigApi>;
  tokens: ReturnType<typeof createSlackConfigTokens>;
  assistantIcon: NonNullable<
    Param<typeof createSlackAppService>["assistantIcon"]
  >;
}

// The image carries this picture beside the sources.
const ASSISTANT_ICON = new URL(
  "../../../../assets/branding/assistant-512.png",
  import.meta.url,
);

export function wireSlackConfig(deps: SlackConfigStageDeps): SlackConfigStage {
  const api = createSlackConfigApi(slackApiOptions(deps));
  const { setAppIcon } = createSlackSystemAppApi(slackApiOptions(deps));
  return {
    api,
    tokens: createSlackConfigTokens({ store: deps.tokenStore, api }),
    assistantIcon: async (configToken, appId) =>
      setAppIcon(configToken, appId, await Bun.file(ASSISTANT_ICON).bytes()),
  };
}

export interface SlackServicesStageDeps {
  access: Pick<
    ReturnType<typeof wireAuthorization>,
    "authorization" | "channelMembers"
  >;
  appStore: SlackBotStageDeps["appStore"];
  secrets: SlackBotStageDeps["secrets"];
  config: SlackConfigStage;
  botApi: SlackBotStage["api"];
  welcome: SlackBotStage["welcome"];
  tokenRevoked: SlackChannelsStage["tokenRevoked"];
  agentAuthority: Param<typeof createSlackChannelSearchService>["agents"];
  inbox: Param<typeof createSlackEventsService>["inbox"];
  sourceMarks: Param<typeof createSlackEventsService>["sourceMarks"];
  emoji: NonNullable<Param<typeof createSlackEventsService>["emoji"]>;
  mirrorEchoes: Param<typeof createSlackEventsService>["mirrorEchoes"];
  people: Param<typeof createSlackEventsService>["people"];
  accountsSeen: AccessEnds["slackAccountsSeen"];
  searchPasses: Param<typeof createSlackEventsService>["searchPasses"];
  codeChannels: NonNullable<
    Param<typeof createSlackEventsService>["codeChannels"]
  >;
  memberNotices: Param<typeof createSlackLastNotice>["store"];
  eventsGate: Param<typeof createSlackEventsService>["gate"];
  identities: AgentIdentityStore;
  installs: SurfaceInstallStore;
  bindings: SurfaceBindingStore;
  installStates: NonNullable<Param<typeof createSlackInstallService>["states"]>;
  approvals: SurfaceAppApprovalStore;
  consoleOrigin: string | null;
  /** The events base, read on each use. */
  eventsPublicUrl: () => Promise<string | null>;
  activeReleaseWarning: NonNullable<
    Param<typeof createSlackAppService>["activeReleaseWarning"]
  >;
  logger: StructuredLogger;
}

/** The stores by which an app is removed: by Slack's event, or in the console. */
export const slackRemovalStores = (
  db: Database,
  key: SecretBox,
  deletionRecords: DeletionRecords,
) => ({
  apps: createPostgresSlackAppStore(db, key, deletionRecords),
  installs: createPostgresSlackInstallStore(db, deletionRecords),
});

/** The services' stores that only close over what they are given. */
export function slackEventsStores(
  db: Database,
  deletionRecords: DeletionRecords,
  secretKey: SecretBox,
): Pick<
  SlackServicesStageDeps,
  | "inbox"
  | "sourceMarks"
  | "emoji"
  | "mirrorEchoes"
  | "people"
  | "accountsSeen"
  | "codeChannels"
  | "memberNotices"
> {
  const editedTexts = { secretKey, rewrite: withEditedText };
  return {
    memberNotices: createPostgresMemberNoticeStore(db),
    inbox: createPostgresSlackInboundEventStore(db, { editedTexts }),
    sourceMarks: createPostgresSlackSourceMarkStore(
      db,
      deletionRecords,
      editedTexts,
    ),
    emoji: {
      ...createPostgresSlackEmojiStore(db),
      ...createPostgresSlackFinishTells(db),
    },
    mirrorEchoes: createPostgresSlackOutboxStore(db),
    people: createPostgresSlackPeopleKindStore(db),
    accountsSeen: createPostgresAccessEnds(db).slackAccountsSeen,
    codeChannels: createPostgresCodeChannelStore(db),
  };
}

/** What stops an agent's active release from answering in Slack, if anything. */
export const slackActiveReleaseWarning =
  (
    db: Database,
    agents: AgentStore,
    catalog: SessionCatalogView,
  ): SlackServicesStageDeps["activeReleaseWarning"] =>
  async (workspaceId, agentId) => {
    const release = (await agents.get(workspaceId, agentId))?.active_settings;
    if (!release) return { code: "no_active_settings" };
    try {
      await resolveAgentRelease(
        { store: agents, catalog },
        workspaceId,
        release.id,
      );
    } catch (error) {
      if (
        error instanceof SessionServiceError &&
        error.code === "AGENT_SETTINGS_UNAVAILABLE"
      ) {
        return { code: "settings_unavailable", settings_id: release.id };
      }
      throw error;
    }
    // Missing and dropped from the catalog take the same fix: a new release.
    return (await releaseStartableIn(db, catalog, workspaceId, release))
      ? null
      : { code: "repository_required", settings_id: release.id };
  };

/** The binding service, with the introductions store that only closes over `db`. */
export function wireSlackBindings(
  db: Database,
  logger: StructuredLogger,
  {
    access,
    ...deps
  }: Omit<Param<typeof createSurfaceBindingService>, "guests" | "members"> & {
    access: Pick<
      ReturnType<typeof wireAuthorization>,
      "channelGuests" | "channelMembers"
    >;
  },
) {
  return createSurfaceBindingService({
    ...deps,
    guests: access.channelGuests,
    members: access.channelMembers,
    introductions: createPostgresChannelIntroductionStore(db),
    unjoined: createPostgresUnjoinedBindings(db),
    logger,
  });
}

export interface SlackServicesStage {
  secrets: ReturnType<typeof createSlackSecretService>;
  signingSecrets: ReturnType<typeof createSlackSigningSecrets>;
  channels: ReturnType<typeof createSlackChannelSearchService>;
  apps: ReturnType<typeof createSlackAppService>;
  events: ReturnType<typeof createSlackEventsService>;
  install: ReturnType<typeof createSlackInstallService>;
  approvals: ReturnType<typeof createSlackAppApprovalService>;
  linkApps: ReturnType<typeof createSlackLinkAppService>;
  lastNotice: SlackLastNotice;
}

/**
 * The events route records each event under its request span: the row keeps
 * that span's traceparent, so the turn the event becomes links back to it.
 */
export function inboxWithRequestTrace(
  inbox: SlackServicesStageDeps["inbox"],
): SlackServicesStageDeps["inbox"] {
  return {
    ...inbox,
    record(event) {
      const span = currentSpanContext();
      return inbox.record(
        span === undefined
          ? event
          : { ...event, traceContext: formatTraceparent(span) },
      );
    },
  };
}

export function wireSlackServices(
  deps: SlackServicesStageDeps,
): SlackServicesStage {
  const { appStore, secrets, config } = deps;
  const { authorization, channelMembers } = deps.access;
  const secretService = createSlackSecretService({
    authorization,
    tokens: config.tokens,
    urls: async () =>
      slackPublicUrlsOf(deps.consoleOrigin, await deps.eventsPublicUrl()),
  });
  const signingSecrets = createSlackSigningSecrets({
    apps: appStore,
    secrets: secrets(),
  });
  const channels = createSlackChannelSearchService({
    authorization,
    agents: deps.agentAuthority,
    apps: appStore,
    secrets: secrets(),
    api: deps.botApi,
    members: channelMembers,
    connected: async (workspaceId, agentId) => {
      const rows = await deps.bindings.list(
        workspaceId,
        agentId,
        SLACK_BINDING_LIST_LIMIT,
      );
      return new Set(rows.flatMap(({ channelId }) => channelId ?? []));
    },
    homeOf: async (workspaceId, agentId) => {
      const rows = await deps.bindings.list(
        workspaceId,
        agentId,
        SLACK_BINDING_LIST_LIMIT,
      );
      return rows.find((row) => row.home)?.channelId ?? null;
    },
    async notFound(workspaceId, agentId, channelId, askedAt) {
      const rows = await deps.bindings.list(
        workspaceId,
        agentId,
        SLACK_BINDING_LIST_LIMIT,
      );
      const bound = rows.find((row) => row.channelId === channelId);
      return (
        bound?.installationId != null &&
        (await deps.bindings.channelNotFound(
          bound.installationId,
          channelId,
          askedAt,
        )) === "gone"
      );
    },
    tokenRevoked: deps.tokenRevoked,
  });
  const lastNotice = createSlackLastNotice({
    store: deps.memberNotices,
    slack: deps.botApi,
    consoleOrigin: deps.consoleOrigin,
    logger: deps.logger,
  });
  const apps = createSlackAppService({
    lastNotice,
    authorization,
    apps: appStore,
    tokens: config.tokens,
    api: config.api,
    consoleOrigin: deps.consoleOrigin,
    eventsPublicUrl: deps.eventsPublicUrl,
    logger: deps.logger,
    onAgentAppChanged: (agentId) => signingSecrets.invalidate(agentId),
    assistantIcon: config.assistantIcon,
    activeReleaseWarning: deps.activeReleaseWarning,
    bots: { secrets: secrets(), api: deps.botApi },
  });
  const events = createSlackEventsService({
    signingSecrets,
    gate: deps.eventsGate,
    inbox: inboxWithRequestTrace(deps.inbox),
    sourceMarks: deps.sourceMarks,
    emoji: deps.emoji,
    mirrorEchoes: deps.mirrorEchoes,
    people: deps.people,
    accountsSeen(seen) {
      // Whether Slack sends these at all, and nothing of whose they are.
      if (seen.accounts.some((account) => account.deactivated)) {
        deps.logger.info("Slack said an account is deactivated", {
          received_at: new Date().toISOString(),
          deleted: true,
        });
      }
      return deps.accountsSeen(seen);
    },
    searchPasses: deps.searchPasses,
    codeChannels: deps.codeChannels,
    apps: appStore,
    identities: deps.identities,
    installs: deps.installs,
    bindings: deps.bindings,
  });
  const install = createSlackInstallService({
    authorization,
    apps: appStore,
    states: deps.installStates,
    approvals: deps.approvals,
    manifests: apps,
    secrets: secrets(),
    tokens: config.tokens,
    identities: deps.identities,
    api: config.api,
    finalize: composeSlackFinalize(
      createSlackEventsFinalize({
        apps,
        publicUrl: deps.eventsPublicUrl,
      }),
      deps.welcome.finalize,
    ),
  });
  const linkApps = createSlackLinkAppService({
    authorization,
    apps: appStore,
    tokens: config.tokens,
    api: config.api,
    consoleOrigin: deps.consoleOrigin,
  });
  return {
    secrets: secretService,
    signingSecrets,
    channels,
    apps,
    events,
    install,
    approvals: createSlackAppApprovalService({
      authorization,
      approvals: deps.approvals,
      tokens: config.tokens,
    }),
    linkApps,
    lastNotice,
  };
}

export interface SlackInteractionsStageDeps {
  db: Database;
  secrets: SlackBotStageDeps["secrets"];
  signingSecrets: SlackServicesStage["signingSecrets"];
  gate: Param<typeof createSlackInteractionService>["gate"];
  botApi: SlackBotStage["api"];
  /** Signs what a window notes, and reads only what it signed. */
  viewSeals: ViewNoteSeals;
  /** Answers whoever pressed on something, seen by them alone. */
  answerPress: ReturnType<typeof createSlackPressAnswer>;
  authorization: Param<typeof createSlackInteractionService>["authorization"];
  agents: AgentIdentityStore;
  bindings: SurfaceBindingStore & SurfaceBindingReads;
  sharing: ChannelSharingReadable;
  guestsIn: ChannelGuestsReadable["guestsIn"];
  pending: Param<typeof createSlackInteractionService>["pending"];
  /** The role's session service: a press continues turns and opens tasks. */
  sessions: Param<typeof createSlackInteractionService>["sessions"] &
    Pick<
      SessionService,
      "createSession" | "appendMessage" | "continuePaused" | "listSessions"
    >;
  channelMembers: Param<typeof slackHome>["channelMembers"];
  startChannels: SessionStartChannels;
  githubOAuth: Param<typeof slackHome>["githubOAuth"];
  catalog: Parameters<typeof slackTaskProposalStarter>[0]["catalog"];
  stops: NonNullable<Param<typeof createSlackInteractionService>["stops"]>;
  tasks: NonNullable<Param<typeof createSlackInteractionService>["tasks"]>;
  outbox: Param<typeof createSlackInteractionService>["outbox"];
  consoleOrigin: string | null;
  lookAroundTargets: Parameters<
    typeof slackTaskProposalStarter
  >[0]["lookAroundTargets"];
  channelReads: Parameters<typeof slackTaskProposalStarter>[0]["channelReads"];
  routineCards: Parameters<typeof slackRoutineCardPresser>[0]["routineCards"];
  logger: StructuredLogger;
  /** What a press of [Block] on the Docker notice saves the agent through. */
  agentSettings: Parameters<typeof slackDockerBlocker>[0]["agentSettings"];
}

export function wireSlackInteractions(deps: SlackInteractionsStageDeps) {
  const { secrets } = deps;
  const links = createPostgresLinkedAccountStore(deps.db);
  const routineProposals = slackRoutineProposalStarter({ ...deps, links });
  return createSlackInteractionService({
    signingSecrets: deps.signingSecrets,
    gate: deps.gate,
    authorization: deps.authorization,
    agents: deps.agents,
    links,
    bindings: deps.bindings,
    pending: deps.pending,
    sessions: deps.sessions,
    boundReplies: createPostgresBoundReplyStore(deps.db),
    stops: deps.stops,
    tasks: deps.tasks,
    codeChannels: createPostgresCodeChannelStore(deps.db),
    proposals: slackTaskProposalStarter({ ...deps, links }),
    routines: slackRoutinePauser({ ...deps, links }),
    docker: slackDockerBlocker({ ...deps, links }),
    addresses: slackAddressAsker({ ...deps, links }),
    routineProposals,
    routineDrafts: routineProposals,
    listen: slackListenChanger({ ...deps, links }),
    waits: slackWaitTurner({ ...deps, links }),
    routineCards: slackRoutineCardPresser({
      ...deps,
      links,
      botTokenOf: (workspaceId, slackAppId) =>
        slackBotToken(secrets(), workspaceId, slackAppId),
    }),
    pausedWork: slackPausedWorkContinuer(deps.db, deps.sessions),
    continues: slackRunContinuer({
      ...deps,
      links,
      threads: createPostgresSessionLinkStore(deps.db),
      codeChannels: deps.channelReads.codeChannels,
    }),
    rearm: slackWaitRearmer({ ...deps, links }),
    home: slackHome(deps),
    asked: createPostgresSlackHomePlaces(deps.db).askedOf,
    handoffs: slackHandoffViewer({ ...deps, links }),
    emoji: {
      asks: createPostgresSlackEmojiStore(deps.db),
      inbox: inboxWithRequestTrace(
        createPostgresSlackInboundEventStore(deps.db),
      ),
      answer: deps.answerPress,
      slack: deps.botApi,
    },
    answerPress: deps.answerPress,
    threadSessions: createPostgresThreadPersonalSessionStore(deps.db),
    viewSeals: deps.viewSeals,
    mcpAsks: {
      store: createPostgresMcpAccountAskStore(deps.db),
      carryOut: wireOwnAccountWork({ ...deps, links }),
    },
    slack: deps.botApi,
    botToken: async (workspaceId, slackAppId) =>
      slackBotToken(secrets(), workspaceId, slackAppId),
    outbox: deps.outbox,
    agentName: (agentId) => agentNameOf(deps.db, agentId),
    connectUrl: slackConnectUrl(deps.consoleOrigin),
    logger: deps.logger,
  });
}

/**
 * What presses a proposal's [Start]: the interactions service for a press in
 * Slack, and the console's route for a press there, both over the one
 * starter. The stores a press reads that only close over `db` are built here.
 */
export function wireSlackPresses(
  deps: Omit<SlackInteractionsStageDeps, "answerPress" | "stops" | "tasks"> &
    Parameters<typeof slackApiOptions>[0] & {
      interrupts: Parameters<typeof createSessionStop>[0]["interrupts"];
    },
) {
  const proposalStart = consoleTaskProposalStart({
    ...deps,
    links: createPostgresLinkedAccountStore(deps.db),
    agentStore: createPostgresAgentStore(deps.db),
  });
  const proposalList = createTaskProposalListService({
    authorization: deps.authorization,
    proposals: createPostgresTaskProposalStore(deps.db),
    channelNames: channelNameGate(deps.startChannels),
  });
  return {
    interactions: wireSlackInteractions({
      ...deps,
      answerPress: createSlackPressAnswer(slackApiOptions(deps)),
      stops: createSessionStop({
        authorization: deps.authorization,
        fromThread: true,
        stops: createPostgresSessionStops(deps.db),
        interrupts: deps.interrupts,
      }),
      tasks: createTaskClose({
        authorization: deps.authorization,
        closes: createPostgresTaskCloses(deps.db),
      }),
    }),
    proposalStartRoutes: (router: ApiRouter) =>
      registerTaskProposalStartRoutes(router, proposalStart, proposalList),
  };
}
