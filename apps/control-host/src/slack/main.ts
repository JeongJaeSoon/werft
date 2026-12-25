import {
  type ConversationTurnId,
  DEFAULT_USER_LOCALE,
  formatSurfaceRef,
  SLACK_NOTICE_MESSAGES,
  type SlackNotice,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  CommitNoticeSender,
  createDatabaseAgentAuthority,
  createPostgresAgentBudgetStore,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresBotTalkFacts,
  createPostgresBoundReplyStore,
  createPostgresCallerLimitGate,
  createPostgresCatalogRepositoryStore,
  createPostgresChannelIntroductionStore,
  createPostgresChannelMemberStore,
  createPostgresConversationCalls,
  createPostgresConversationProposals,
  createPostgresConversationReplies,
  createPostgresConversationRoutes,
  createPostgresConversationRoutineProposals,
  createPostgresConversationStore,
  createPostgresConversationTasks,
  createPostgresConversationTurnQueue,
  createPostgresInstallationSettingsStore,
  createPostgresJudgmentAnswers,
  createPostgresJudgmentBufferStore,
  createPostgresLinkedAccountStore,
  createPostgresLinkedSlackAccountStore,
  createPostgresLookAroundPosts,
  createPostgresMentionTurnRetries,
  createPostgresMentionTurnStatuses,
  createPostgresRoutinePausedLines,
  createPostgresRoutineRunDownLines,
  createPostgresRoutineRunNotices,
  createPostgresRoutineRunTurns,
  createPostgresRoutineStore,
  createPostgresSecretStore,
  createPostgresSessionControl,
  createPostgresSessionLinkStore,
  createPostgresSessionReader,
  createPostgresSessionRestartStore,
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresSlackAppStore,
  createPostgresSlackEmojiStore,
  createPostgresSlackInboundEventStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  createPostgresThreadConversationReads,
  createPostgresTurnInterrupts,
  createPostgresUnsureAnswerStore,
  createPostgresWaitAuthorStore,
  type Database,
  dropUnopenedSessionLink,
  endShadowDays,
  endSourceDeletedSession,
  findLiveRole,
  getSlackAppSettings,
  lookAroundRead,
  newSessionGitHubReaders,
  providerRefused,
  readSettingsGeneration,
  rolloutOf,
  sendNoticesAfterCommit,
  takeMentionCarried,
} from "@werft-ai/db";
import {
  createEnforcedPool,
  JOB_POOL_TIMEOUTS,
  SEQUENTIAL_ROLE_POOL_MAX,
} from "@werft-ai/db/pool";
import { noopTracer, type StructuredLogger } from "@werft-ai/observability";
import type { OtelTracer } from "@werft-ai/observability/otel";
import {
  type AuthorizationPolicy,
  agentReleaseReaders,
  CATALOG_REFRESH_MS,
  type ConversationRouteOutcome,
  type ConversationTaskOutcome,
  channelSharingNow,
  createCatalogRegistry,
  createConversationCalls,
  createDmRequesterCheck,
  createInterruptService,
  createSessionService,
  createSessionStop,
  createThreadSessionRouter,
  endMentionTurns,
  InstallationConfigUnavailableError,
  type MentionTurnStatusStore,
  type PendingConversationTask,
  type RoutinePassResult,
  registryCatalog,
  repositoryView,
  routeConversationTurn,
  routineRunPlaces,
  routineRunThreads,
  runRoutinePass,
  type SecretKey,
  type SurfaceInboundEventStore,
  type SurfaceOutboxWriter,
  settingsView,
  spawnConversationTask,
  withConsoleRepositories,
} from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import {
  installedRuntimeKinds,
  loadSecretKey,
  runtimeVersionsFromEnv,
} from "../api/catalog-config.ts";
import {
  createMentionConversationTurns,
  createUnsolicitedConversationTurns,
  createWebInputConversationTurns,
  TURN_TAKE_MS,
} from "../api/conversation-runtime.ts";
import { extensionDepsFor } from "../api/extension-deps.ts";
import { eventNeutralizer } from "../api/neutral-fields.ts";
import { consoleOriginFrom, slackApiUrlFrom } from "../api/slack-config.ts";
import { queueDatabaseUrl } from "../database-url.ts";
import { requireDeletionsReplayed } from "../job-database.ts";
import { PASS_LOOP_ROLES } from "../pass-loop/loop.ts";
import { roleLogger } from "../role-logger.ts";
import {
  wireAuthorization,
  wireLinkedSlackKinds,
} from "../wiring/authorization.ts";
import {
  type SlackAuthorApi,
  slackCarriedAuthors,
} from "../wiring/carried-authors.ts";
import {
  wireChannelReadGate,
  wireOutboxReadChecks,
} from "../wiring/channel-reading.ts";
import {
  agentSlackBotToken,
  checkWaitAuthors,
  createOutboxSlackNoticeSink,
  createSlackAudienceCache,
  createSlackBotApi,
  createSlackChannelSharingReader,
  createSlackEnqueueErrors,
  drainSlackInbox,
  drainSlackOutbox,
  type SlackAudienceCache,
  type SlackInboundHandler,
  type SlackInboxDrain,
  type SlackNoticeSink,
  setMentionThreadStatus,
  settleUnsureAnswers,
  slackOriginWording,
  slackWerftNoticeEphemeral,
} from "../wiring/chat-slack.ts";
import { agentRepositoriesOn } from "../wiring/github-agent-context.ts";
import {
  type InstallationConfigSource,
  installationConfigOf,
} from "../wiring/installation-config.ts";
import { wireLookAroundWatch } from "../wiring/look-around-watch.ts";
import { releaseStartRefusalIn } from "../wiring/release-startable.ts";
import {
  slackApiOptions,
  wireSlackChannelMembers,
  wireSlackRoutineThreadFinder,
  wireSlackSessionPlace,
} from "../wiring/slack-api.ts";
import { createMentionRequesterCheck } from "../wiring/slack-requester-check.ts";
import { slackRoutineRunCloser } from "../wiring/slack-routine-pause.ts";
import { slackConnectUrl } from "../wiring/slack-shared.ts";
import {
  flushSlackSpans,
  slackFetch,
  slackTracer,
  tracedSlackDelivery,
  tracedSlackInbound,
} from "../wiring/slack-tracing.ts";
import {
  type SlackOutbound,
  type SlackOutboundDeps,
  wireSlackInbound,
  wireSlackOutbound,
} from "../wiring/slack-worker.ts";
import { wireInbox } from "../wiring/waits.ts";
import {
  slackChannelIntroductionStep,
  slackChannelIntroductions,
} from "./channel-introductions.ts";
import {
  slackChannelKindCheck,
  slackChannelKindCheckStep,
} from "./channel-kind-check.ts";
import { slackFollowUpStep, slackFollowUpWakes } from "./follow-up-wakes.ts";
import { slackLinkedKindFill } from "./linked-kinds.ts";
import { slackLookAroundChannels } from "./look-around-channels.ts";
import { outboxStoreDown } from "./outbox-store-down.ts";
import {
  slackPublishDms,
  slackPublishNoticeStep,
  slackPublishNotices,
} from "./publish-notices.ts";
import {
  slackFinishTellsStep,
  slackRequestMarksStep,
} from "./request-marks.ts";
import { slackShadowDayStep } from "./shadow-days.ts";
import { slackThreadWaitWakes } from "./thread-wait-wakes.ts";
import { slackWelcomeSweep, slackWelcomeSweepStep } from "./welcome-sweep.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export function slackRoleSettings(): {
  batchSize: number;
  leaseMs: number;
  passBudgetMs: number;
} {
  return {
    batchSize: 10,
    leaseMs: 60_000,
    passBudgetMs: (PASS_LOOP_ROLES.slack.passTimeoutSec * 1000) / 2,
  };
}

/**
 * One of the console's Slack waits, in ms, for this pass. While it cannot be
 * read it is null and `unread` holds why; what it decides is not done on a
 * time nobody chose.
 */
export async function slackWaitMs(
  config: Pick<InstallationConfigSource, "get">,
  key: "slack_input_hold_sec" | "slack_task_reply_wait_sec",
): Promise<{
  ms: number | null;
  unread: InstallationConfigUnavailableError | null;
}> {
  try {
    return { ms: (await config.get(key)) * 1000, unread: null };
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    return { ms: null, unread: error };
  }
}

/**
 * What one inbox pass runs by: how long a task's reply is waited for, from the
 * console, or null while it cannot be read (nothing is judged on a time nobody
 * chose).
 */
export async function slackInboxPassSettings(
  config: Pick<InstallationConfigSource, "get">,
): Promise<{ taskReplyWaitMs: number | null }> {
  const wait = await slackWaitMs(config, "slack_task_reply_wait_sec");
  return { taskReplyWaitMs: wait.ms };
}

/**
 * Whether this pass lets closed sessions' threads go, by the console's
 * `slack_close_links`. While it cannot be read no link closes and `unread`
 * holds why: the rest of the pass runs, then the pass fails on it, and a
 * later pass closes what this one left.
 */
export async function slackCloseLinks(
  config: Pick<InstallationConfigSource, "get">,
  logger: Pick<StructuredLogger, "warn">,
): Promise<{
  closeLinks: boolean;
  unread: InstallationConfigUnavailableError | null;
}> {
  try {
    return { closeLinks: await config.get("slack_close_links"), unread: null };
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    logger.warn("Slack link closing skipped: its setting cannot be read", {
      error: error.message,
      setting: error.key,
    });
    return { closeLinks: false, unread: error };
  }
}

/**
 * What one outbox pass runs by: the role's settings, and the console's hold
 * and switch. A held row closes on no time nobody chose: while the hold
 * cannot be read none closes, and the pass fails on it once drained.
 */
export async function slackOutboxPassSettings(
  config: Pick<InstallationConfigSource, "get">,
  settings: ReturnType<typeof slackRoleSettings>,
  logger: Pick<StructuredLogger, "warn">,
) {
  const hold = await slackWaitMs(config, "slack_input_hold_sec");
  if (hold.unread !== null) {
    logger.warn("Slack held rows left held: their setting cannot be read", {
      error: hold.unread.message,
      setting: hold.unread.key,
    });
  }
  const links = await slackCloseLinks(config, logger);
  return {
    batchSize: settings.batchSize,
    leaseMs: settings.leaseMs,
    inputHoldMs: hold.ms,
    closeLinks: links.closeLinks,
    unread: links.unread ?? hold.unread,
  };
}

/**
 * The outbox half of a pass: `drain` runs by the pass's settings, and the pass
 * then fails on a setting it could not read, its own or `unreadBefore`, one
 * an earlier step of the pass could not.
 */
export async function slackOutboxPass(
  config: Pick<InstallationConfigSource, "get">,
  settings: ReturnType<typeof slackRoleSettings>,
  logger: Pick<StructuredLogger, "info" | "warn">,
  drain: (
    outboxSettings: Omit<
      Awaited<ReturnType<typeof slackOutboxPassSettings>>,
      "unread"
    >,
  ) => ReturnType<typeof drainSlackOutbox>,
  unreadBefore: InstallationConfigUnavailableError | null = null,
): Promise<void> {
  const { unread, ...outboxSettings } = await slackOutboxPassSettings(
    config,
    settings,
    logger,
  );
  const sent = await drain(outboxSettings);
  if (sent.enqueued + sent.claimed + sent.uncertain + sent.linksClosed > 0) {
    logger.info("Slack outbox pass", sent);
  }
  const failed = unread ?? unreadBefore;
  if (failed !== null) throw failed;
}

/**
 * The routines' step of a pass. A step that fails is logged and leaves the
 * outbox its pass; a setting it could not read is handed back, for the pass
 * to fail on once its outbox has gone.
 */
export async function slackRoutineStep(
  run: () => Promise<RoutinePassResult>,
  logger: Pick<StructuredLogger, "info" | "warn">,
): Promise<InstallationConfigUnavailableError | null> {
  try {
    const runs = await run();
    if (Object.values(runs).some((count) => count > 0)) {
      logger.info("Slack routine runs pass", runs);
    }
    return null;
  } catch (error) {
    logger.warn("Slack routine runs pass failed", {
      error: error instanceof Error ? error.message : "error",
    });
    return error instanceof InstallationConfigUnavailableError ? error : null;
  }
}

/**
 * The routines' step, then the outbox's: a run's line goes out in the pass
 * that wrote it, and a setting either step could not read fails the pass
 * once the outbox has gone, the outbox's own first.
 */
export async function slackRoutinesThenOutbox(
  config: Pick<InstallationConfigSource, "get">,
  settings: ReturnType<typeof slackRoleSettings>,
  logger: Pick<StructuredLogger, "info" | "warn">,
  routines: () => Promise<RoutinePassResult>,
  drain: Parameters<typeof slackOutboxPass>[3],
): Promise<void> {
  const routinesUnread = await slackRoutineStep(routines, logger);
  await slackOutboxPass(config, settings, logger, drain, routinesUnread);
}

/** The inbox a pass drains. */
export function slackInbox(
  db: Database,
  logger: Pick<StructuredLogger, "info" | "warn">,
) {
  return createPostgresSlackInboundEventStore(db, { logger });
}

export function slackRoleStartup(environment: Environment): {
  secretKey: SecretKey;
} {
  queueDatabaseUrl(environment);
  return { secretKey: loadSecretKey(environment) };
}

const slackCatalogRegistry = (db: Database) =>
  createCatalogRegistry({
    repositories: createPostgresCatalogRepositoryStore(db),
    generation: { read: () => readSettingsGeneration(db) },
    settings: {
      read: async () =>
        settingsView(
          await createPostgresInstallationSettingsStore(db, null).read(),
          () => SLACK_ROLE_CREDENTIAL,
        ),
    },
  });

export function slackCatalog(
  db: Database,
  environment: Environment,
  registry = slackCatalogRegistry(db),
) {
  const runtimeVersions = runtimeVersionsFromEnv(environment);
  return registryCatalog(
    {
      repositories: {},
      ...(runtimeVersions === undefined
        ? {}
        : { runtime_versions: runtimeVersions }),
    },
    registry,
    // The api's catalog, so a release the console's repositories allow runs
    // here too.
    (rows, settings) => slackRepositoryViews(rows, settings?.repositories),
  );
}

export function slackRepositoryViews(
  ...args: Parameters<typeof withConsoleRepositories>
) {
  return Object.fromEntries(
    Object.entries(withConsoleRepositories(...args)).map(([id, repository]) => [
      id,
      repositoryView(repository),
    ]),
  );
}

// Stands in for every credential in the slack role's settings: never sent.
const SLACK_ROLE_CREDENTIAL = "slack-role-holds-no-credential";

export function slackSessionHandler(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Environment;
  logger: StructuredLogger;
  secretKey: SecretKey;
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
}): SlackInboundHandler {
  const { db, environment, logger } = deps;
  const catalog = deps.catalog ?? slackCatalog(db, environment);
  const {
    authorization,
    sessions,
    channelMembers,
    guestPauses,
    channelGuests,
  } = slackSessionServices({ ...deps, catalog });

  const agentStore = createPostgresAgentStore(db);
  const { secretKey } = deps;
  const secrets = createPostgresSecretStore(db, secretKey);
  const consoleOrigin = consoleOriginFrom(environment);
  const identities = createPostgresAgentIdentityStore(db);
  const bindings = createPostgresSurfaceBindingStore(db);
  return wireSlackInbound({
    ...(deps.audienceCache === undefined
      ? {}
      : { audienceCache: deps.audienceCache }),
    apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(environment),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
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
    outbox: createPostgresSlackOutboxStore(db),
    threadConversations: createPostgresThreadConversationReads(db),
    conversations: createPostgresConversationStore(db),
    buffer: createPostgresJudgmentBufferStore(db),
    boundReplies: createPostgresBoundReplyStore(db),
    botTalk: createPostgresBotTalkFacts(db),
    ...(deps.taskReplyWaitMs === undefined
      ? {}
      : { taskReplyWaitMs: deps.taskReplyWaitMs }),
    mentionTurns: createMentionConversationTurns({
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
    pending: wireInbox(db, authorization).pendingRequests,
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
    emojiAsks: createPostgresSlackEmojiStore(db),
    introductions: createPostgresChannelIntroductionStore(db),
    cards: createPostgresSlackOutboxStore(db).cards,
    logger,
  });
}

/**
 * The policy and the session service a Slack input and a turn's task both
 * go through: the same task.spawn judgment and the same session admission.
 */
function slackSessionServices(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Environment;
  logger: StructuredLogger;
  secretKey: SecretKey;
  slackApiUrl?: string;
  fetch?: typeof fetch;
  catalog: ReturnType<typeof slackCatalog>;
}) {
  const { db, environment, logger, catalog } = deps;
  const send = deps.fetch === undefined ? {} : { fetch: deps.fetch };
  // A press on a card outside the session's channel asks Slack.
  const { authorization, channelMembers, guestPauses, channelGuests } =
    wireAuthorization({
      db,
      apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(environment),
      ...send,
      appStore: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: () => createPostgresSecretStore(db, deps.secretKey),
      logger,
    });
  const agentStore = createPostgresAgentStore(db);
  const controls = createPostgresSessionControl(db, {
    connect: () => deps.pool.connect(),
    logger,
  });
  const sessions = createSessionService({
    originWording: slackOriginWording,
    authorization,
    inputs: createPostgresSessionUnitOfWork(db),
    controls,
    reader: createPostgresSessionReader(db, {
      logger,
      neutralize: eventNeutralizer(logger),
      line: installationConfigOf(db, logger).lineRules(),
    }),
    catalog,
    releases: {
      ...agentReleaseReaders(agentStore, catalog),
      ...newSessionGitHubReaders(db),
    },
    extensions: extensionDepsFor(db),
    callerLimits: createPostgresCallerLimitGate(db, logger),
    limits: installationConfigOf(db, logger).sessionLimits,
    place: wireSlackSessionPlace({
      apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(environment),
      ...send,
      appStore: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: () => createPostgresSecretStore(db, deps.secretKey),
      bindings: createPostgresSurfaceBindingStore(db),
      db,
      members: channelMembers,
      logger,
    }),
  });
  return {
    authorization,
    controls,
    sessions,
    channelMembers,
    guestPauses,
    channelGuests,
  };
}

/**
 * What a mention turn that decided spawn_task opens, or hands to an open task
 * when it decided route_to_task: judged again here, as the turn ends, on the
 * Slack subject the mention was judged on.
 */
type TaskRequester = Pick<
  PendingConversationTask,
  "turnId" | "workspaceId" | "subject"
> & {
  thread: Pick<
    PendingConversationTask["thread"],
    "appId" | "teamId" | "channelId" | "threadTs" | "messageTs" | "aboutTs"
  >;
};

/**
 * A task or route refusal told to its requester alone, now rather than
 * queued; false when it was not taken, and the line falls back to the thread.
 */
export async function tellSlackRequester(
  deps: {
    logger: Pick<StructuredLogger, "warn">;
    slack: Pick<SlackOutbound["api"], "postEphemeral">;
    botToken: SlackOutbound["botToken"];
    outbox: Pick<SurfaceOutboxWriter, "readerLocale">;
  },
  task: TaskRequester,
  notice: SlackNotice,
): Promise<boolean> {
  const slackUserId = task.subject?.slackUserId;
  if (slackUserId === undefined || task.thread.appId === null) {
    return false;
  }
  try {
    const token = await deps.botToken(task.workspaceId, task.thread.appId);
    if (token === null) return false;
    // A requester unlinked or never linked has no Werft language, so
    // reads the deployment's: Slack events carry no locale, and asking
    // users.info for one would spend a call on every such refusal.
    const locale =
      (await deps.outbox.readerLocale({
        workspaceId: task.workspaceId,
        teamId: task.thread.teamId,
        surfaceUserId: slackUserId,
      })) ?? DEFAULT_USER_LOCALE;
    const { message, ...link } = notice;
    const sent = await deps.slack.postEphemeral(token, {
      channelId: task.thread.channelId,
      userId: slackUserId,
      // Asked in the channel itself: nobody has opened its thread yet.
      threadTs:
        task.thread.threadTs === (task.thread.aboutTs ?? task.thread.messageTs)
          ? ""
          : task.thread.threadTs,
      ...slackWerftNoticeEphemeral(
        { text: SLACK_NOTICE_MESSAGES[locale][message], locale, ...link },
        task.thread.channelId,
      ),
    });
    const body = sent.body as { ok?: unknown } | null;
    return sent.httpStatus === 200 && body?.ok === true;
  } catch (error) {
    deps.logger.warn("Task refusal not sent to its requester", {
      turn_id: task.turnId,
      error: error instanceof Error ? error.name : "error",
    });
    return false;
  }
}

export function slackConversationTasks(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Environment;
  logger: StructuredLogger;
  secretKey: SecretKey;
  catalog: ReturnType<typeof slackCatalog>;
  slack: Pick<SlackOutbound["api"], "postEphemeral"> & SlackAuthorApi;
  botToken: SlackOutbound["botToken"];
  outbox: SurfaceOutboxWriter;
  slackApiUrl?: string;
  fetch?: typeof fetch;
}): {
  spawn(turnId: ConversationTurnId): Promise<ConversationTaskOutcome>;
  route(turnId: ConversationTurnId): Promise<ConversationRouteOutcome>;
} {
  const { db, logger } = deps;
  const { authorization, sessions, channelMembers } =
    slackSessionServices(deps);
  const shared = {
    links: createPostgresSessionLinkStore(db),
    authorization,
    sessions,
    carriedAuthors: slackCarriedAuthors({
      db,
      slack: deps.slack,
      botToken: (workspaceId, agentId) =>
        agentSlackBotToken(
          {
            apps: createPostgresSlackAppStore(db, deps.secretKey),
            secrets: createPostgresSecretStore(db, deps.secretKey),
          },
          workspaceId,
          agentId,
        ),
      logger,
    }),
    connectUrl: slackConnectUrl(consoleOriginFrom(deps.environment)),
    logger,
    tellRequester: (task: TaskRequester, notice: SlackNotice) =>
      tellSlackRequester(deps, task, notice),
  };
  const notices = createOutboxSlackNoticeSink(deps.outbox);
  const tasks = {
    ...shared,
    threads: createThreadSessionRouter({
      links: shared.links,
      sessions,
      conversations: createPostgresConversationStore(db),
    }),
    store: createPostgresConversationTasks(db, deps.secretKey),
    repositoriesOf: agentRepositoriesOn(db, deps.catalog),
    channelReads: wireChannelReadGate({
      db,
      apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(deps.environment),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      appStore: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: () => createPostgresSecretStore(db, deps.secretKey),
      logger,
      access: { authorization, channelMembers },
    }),
    // The receive path's own notice for a DM from an unlinked person: the
    // same once key, so a thread told it already is not told again.
    async tellLinkInDm(
      task: PendingConversationTask,
      notice: SlackNotice,
      reason: string,
    ) {
      const slackUserId = task.subject?.slackUserId;
      if (slackUserId === undefined || task.thread.appId === null) return;
      await notices.record({
        workspaceId: task.workspaceId,
        agentId: task.agentId,
        installationId: task.thread.installationId,
        slackAppId: task.thread.appId,
        teamId: task.thread.teamId,
        channelId: task.thread.channelId,
        threadTs: task.thread.threadTs,
        slackUserId,
        reason,
        notice,
        onceKey: `${task.thread.installationId}:${formatSurfaceRef(task.thread.channelId, task.thread.threadTs)}:${slackUserId}`,
      });
    },
  };
  const routes = {
    ...shared,
    store: createPostgresConversationRoutes(db, deps.secretKey),
  };
  return {
    spawn: (turnId) => spawnConversationTask(tasks, turnId),
    route: (turnId) => routeConversationTurn(routes, turnId),
  };
}

/** Whether another organization shares an agent's channel now. */
function slackSharingNow(deps: {
  db: Database;
  secretKey: SecretKey;
  slack: Parameters<typeof createSlackChannelSharingReader>[0]["slack"];
}) {
  const { db, secretKey, slack } = deps;
  return channelSharingNow({
    sharing: createSlackChannelSharingReader({
      apps: createPostgresSlackAppStore(db, secretKey),
      secrets: createPostgresSecretStore(db, secretKey),
      slack,
      bindings: createPostgresSurfaceBindingStore(db),
    }),
  });
}

/** The same of an outbox row's channel, from its live binding's last word. */
export function slackOutboxSharing(
  deps: Parameters<typeof slackSharingNow>[0],
): Parameters<typeof drainSlackOutbox>[0]["sharingOf"] {
  const sharingNow = slackSharingNow(deps);
  const bindings = createPostgresSurfaceBindingStore(deps.db);
  return async ({ workspaceId, agentId, installationId, channelId }) =>
    sharingNow({
      ...(await bindings.findLiveSlackChannel(installationId, channelId)),
      workspaceId,
      agentId,
      channelId,
    });
}

/**
 * The pass's step that opens routines' runs and reads the open ones for
 * their end. A run waits its turn in its thread's conversation line behind
 * the mentions before it; its session goes through the session service a
 * mention's does, asked as its routine; its line goes through the outbox,
 * so the step runs before the outbox is drained.
 */
export function slackRoutineRuns(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Environment;
  logger: StructuredLogger;
  secretKey: SecretKey;
  catalog: ReturnType<typeof slackCatalog>;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  /** How long one pass may run, past which its claims are taken over. */
  claimMs: number;
  slackApiUrl?: string;
  fetch?: typeof fetch;
}) {
  const { db, logger } = deps;
  const { authorization, controls, sessions, channelMembers } =
    slackSessionServices(deps);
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
  const bindings = createPostgresSurfaceBindingStore(db);
  const pass: Parameters<typeof runRoutinePass>[0] = {
    store,
    threadFinder: wireSlackRoutineThreadFinder({
      apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(deps.environment),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      appStore: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: () => createPostgresSecretStore(db, deps.secretKey),
    }),
    placeOf: routineRunPlaces({
      holdOf: store.holdOf,
      agents: createPostgresAgentStore(db),
      identities: createPostgresAgentIdentityStore(db),
      bindings,
      places: createPostgresJudgmentBufferStore(db),
      apps,
      thread: routineRunThreads({
        threads,
        work: createPostgresBoundReplyStore(db),
        sessions: store,
        authorization,
      }),
      budgets: createPostgresAgentBudgetStore(db),
      providerRefused: (call) => providerRefused(db, call),
      sharingOf: slackSharingNow({
        db,
        secretKey: deps.secretKey,
        slack: botApi,
      }),
    }),
    notice: createPostgresRoutineRunNotices(db, deps.outbox),
    serverDown: createPostgresRoutineRunDownLines(db, deps.outbox),
    members: channelMembers,
    pausedMissed: createPostgresRoutinePausedLines(db, deps.outbox),
    postLookAroundProposals: createPostgresLookAroundPosts(db),
    closeNotice: slackRoutineRunCloser({
      db,
      secrets: () => createPostgresSecretStore(db, deps.secretKey),
      botApi,
    }),
    turns: createPostgresRoutineRunTurns(db, deps.secretKey),
    threads,
    dropUnopenedLink: (link) => dropUnopenedSessionLink(db, link),
    watched: wireLookAroundWatch({ db, catalog: deps.catalog }),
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
    links,
    logger,
  };
  return (options: { limit: number; deadline: number }) =>
    runRoutinePass(pass, options);
}

/**
 * How long a proposal opened now stays open: the installation's seconds, read
 * as each proposal opens.
 */
export const taskProposalOpenForMs =
  (db: Database, logger: Pick<StructuredLogger, "warn">) => async () =>
    (await installationConfigOf(db, logger).get("task_proposal_open_sec")) *
    1000;

/**
 * The pass's step that ends mention turns and sets their threads back from
 * "processing", each once: also the one that ends a turn out of time, so the
 * time limit holds as long as the passes run.
 */
export function slackMentionTurnEndings(deps: {
  db: Database;
  secretKey: SecretKey;
  catalog: Parameters<typeof createConversationCalls>[0]["catalog"];
  slack: Parameters<typeof setMentionThreadStatus>[0]["slack"] &
    Parameters<typeof createMentionRequesterCheck>[0]["slack"];
  botToken: Parameters<typeof setMentionThreadStatus>[0]["botToken"];
  /** Judges who asked again before their message is tried again. */
  authorization: AuthorizationPolicy;
  logger: StructuredLogger;
  limit: number;
  /** How long one pass may run, past which its claims are taken over. */
  claimMs: number;
  deadline: number;
  now?: () => Date;
  statuses?: MentionTurnStatusStore;
  tasks: Parameters<typeof endMentionTurns>[0]["tasks"];
  consoleOrigin?: string | null;
}) {
  const { db } = deps;
  const statuses = deps.statuses ?? createPostgresMentionTurnStatuses(db);
  const queue = createPostgresConversationTurnQueue(db, deps.secretKey);
  const calls = createConversationCalls({
    store: createPostgresConversationCalls(db, {
      mentionCarried: takeMentionCarried,
    }),
    catalog: deps.catalog,
  });
  const retries = createPostgresMentionTurnRetries(
    db,
    deps.secretKey,
    deps.now,
    deps.consoleOrigin,
  );
  const agents = createPostgresAgentStore(db);
  const mentionTurns = createMentionConversationTurns({
    calls,
    queue,
    statuses,
    agents,
    catalog: deps.catalog,
    runtimeKinds: installedRuntimeKinds,
    retries: {
      requestOf: (turnId) => retries.requestOf(turnId),
      requesterRefusal: createMentionRequesterCheck({
        authorization: deps.authorization,
        agents: createPostgresAgentIdentityStore(db),
        links: createPostgresLinkedAccountStore(db),
        bindings: createPostgresSurfaceBindingStore(db),
        agentDetails: agents,
        apps: createPostgresSlackAppStore(db, deps.secretKey),
        slack: deps.slack,
        botToken: deps.botToken,
        connectUrl: slackConnectUrl(deps.consoleOrigin ?? null),
      }),
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  // A web input's turn ends here too, with no Slack thread: a web DM's
  // turns end only while this role runs.
  const webTurns = createWebInputConversationTurns({
    calls,
    queue,
    agents,
    rollouts: { rolloutOf: (place) => rolloutOf(db, place) },
    catalog: deps.catalog,
    runtimeKinds: installedRuntimeKinds,
    retries: {
      webRequestOf: (turnId) => retries.webRequestOf(turnId),
      webRequeueOf: (turnId) => retries.webRequeueOf(turnId),
      requesterRefusal: createDmRequesterCheck({
        authorization: deps.authorization,
        agents,
        usage: createDatabaseAgentAuthority(db),
        roleOf: (userId, workspaceId) => findLiveRole(db, userId, workspaceId),
      }),
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  // An unasked turn its topic's place was refused to queues its next try here.
  const unaskedTurns = createUnsolicitedConversationTurns({
    calls,
    queue,
    statuses,
    agents,
    catalog: deps.catalog,
    runtimeKinds: installedRuntimeKinds,
    retries,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  // One value for both kinds of proposal, so neither can open for another time.
  const openForMs = taskProposalOpenForMs(db, deps.logger);
  return endMentionTurns({
    statuses,
    queue,
    replies: createPostgresConversationReplies(
      db,
      createPostgresSlackOutboxStore(db),
      createPostgresConversationProposals(db, { openForMs }),
      createPostgresConversationRoutineProposals(db, { openForMs }),
    ),
    tasks: deps.tasks,
    calls,
    retries,
    answers: createPostgresJudgmentAnswers(db),
    retry: (turnId, queuing) => mentionTurns.retry(turnId, queuing),
    retryWeb: (turnId, queuing) => webTurns.retry(turnId, queuing),
    requeueWeb: (turnId) => webTurns.requeue(turnId),
    retryUnasked: (turnId) => unaskedTurns.retry(turnId),
    setStatus: (turn, status) =>
      setMentionThreadStatus(
        { slack: deps.slack, botToken: deps.botToken },
        turn,
        status,
      ),
    takeMs: TURN_TAKE_MS,
    claimMs: deps.claimMs,
    limit: deps.limit,
    deadline: deps.deadline,
    logger: deps.logger,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
}

/**
 * Inbox events acted on at once, each in its own channel. Every one may hold
 * a pool client, so the pool grows by as many (see the connection budget in
 * the self-hosting database reference).
 */
export const SLACK_INBOX_CONCURRENCY = 4;
export const SLACK_ROLE_POOL_MAX =
  SEQUENTIAL_ROLE_POOL_MAX - 1 + SLACK_INBOX_CONCURRENCY;

// The pass child serves pass after pass, so this flips each pass: statuses
// and posts take turns at the start of the outbox window.
let statusesFirst = false;
const audienceCache = createSlackAudienceCache();
// Slack's rate limit on opening a DM holds for every pass until it is over.
const dmOpenWait = { until: 0, streak: 0 };
// So does not being told who reads a channel, for the time it is held.
const readersUntold = new Map<string, number>();
// And a post that throws as it is queued is timed from its first throw.
const enqueueErrors = createSlackEnqueueErrors();
function nextStatusesFirst(): boolean {
  statusesFirst = !statusesFirst;
  return statusesFirst;
}
// Built once per pass child; each pass sends what it drew before it ends.
let tracerOnce: Promise<OtelTracer | undefined> | undefined;

/** What the pass's Slack calls send through: a CLIENT span each while tracing is on. */
export function slackSend(otel: OtelTracer | undefined): {
  fetch?: typeof fetch;
} {
  return otel === undefined ? {} : { fetch: slackFetch(otel) };
}

export function slackOutboundDeps(
  otel: OtelTracer | undefined,
  deps: Omit<SlackOutboundDeps, "fetch">,
): SlackOutboundDeps {
  return { ...deps, ...slackSend(otel) };
}

/** What a pass child opens at its first pass and keeps for the next ones. */
function openSlackRole(environment: Environment) {
  const logger = roleLogger(environment);
  const pool = createEnforcedPool(
    queueDatabaseUrl(environment),
    logger,
    "slack",
    JOB_POOL_TIMEOUTS,
    { max: SLACK_ROLE_POOL_MAX },
  );
  // What a pass tells (a session queued for the scheduler, a worker's next
  // input, a conversation turn) leaves after its commit, on a connection of
  // its own.
  const notices = new CommitNoticeSender(
    queueDatabaseUrl(environment),
    logger,
    "slack-notify",
  );
  const db = sendNoticesAfterCommit(drizzle(pool, { schema }), notices);
  const registry = slackCatalogRegistry(db);
  return {
    environment,
    logger,
    pool,
    db,
    registry,
    catalog: slackCatalog(db, environment, registry),
    /** Sends the last of what its passes told. */
    async close() {
      await pool.end();
      await notices.close();
    },
  };
}
type SlackRole = ReturnType<typeof openSlackRole>;

/** One pass alone: what it opened ends with it. */
export async function main(
  environment: Environment = process.env,
): Promise<SlackInboxDrain> {
  const role = openSlackRole(environment);
  try {
    return await slackPass(role);
  } finally {
    await role.close();
  }
}

let kept: SlackRole | undefined;

/**
 * A pass of the serving child, on what its first pass opened. One that fails
 * ends the child, and what it kept with it.
 */
export async function servedPass(
  environment: Environment = process.env,
): Promise<void> {
  kept ??= openSlackRole(environment);
  try {
    await slackPass(kept);
  } catch (error) {
    await kept.close();
    kept = undefined;
    throw error;
  }
}

async function slackPass({
  environment,
  logger,
  pool,
  db,
  registry,
  catalog,
}: SlackRole): Promise<SlackInboxDrain> {
  const settings = slackRoleSettings();
  tracerOnce ??= slackTracer(environment);
  const otel = await tracerOnce;
  const tracer = otel ?? noopTracer;
  const send = slackSend(otel);
  const passOver = new AbortController();
  try {
    await requireDeletionsReplayed(db);
    // Inbox and outbox share one pass budget. The inbox stops at half of it,
    // so a steady stream of mentions cannot starve the answers.
    const started = Date.now();
    const deadline = started + settings.passBudgetMs;
    const { secretKey } = slackRoleStartup(environment);
    // The pass's one read of the console's settings: the inbox's wait now,
    // the outbox's hold and switch from the same.
    const config = installationConfigOf(db, logger);
    const { taskReplyWaitMs } = await slackInboxPassSettings(config);
    // Read again when a connection or a repository changed, and now and then
    // whatever the generation says: a restored database's may be lower.
    await registry.caughtUp();
    await registry.refresh(CATALOG_REFRESH_MS);
    const outbox = createPostgresSlackOutboxStore(db, {
      neutralize: eventNeutralizer(logger),
    });
    const drain = await drainSlackInbox({
      inbox: slackInbox(db, logger),
      handler: tracedSlackInbound(
        tracer,
        slackSessionHandler({
          db,
          pool,
          environment,
          logger,
          secretKey,
          ...send,
          leaseMs: settings.leaseMs,
          notices: createOutboxSlackNoticeSink(outbox),
          catalog,
          audienceCache,
          taskReplyWaitMs,
        }),
      ),
      logger,
      concurrency: SLACK_INBOX_CONCURRENCY,
      leaseMs: settings.leaseMs,
      deadline: started + settings.passBudgetMs / 2,
    });
    if (drain.claimed > 0) logger.info("Slack inbox pass", drain);
    const secrets = createPostgresSecretStore(db, secretKey);
    const consoleOrigin = consoleOriginFrom(environment);
    const {
      api: slackApi,
      botToken,
      delivery,
      foot,
    } = wireSlackOutbound(
      slackOutboundDeps(otel, {
        posts: outbox,
        apiUrl: slackApiUrlFrom(environment),
        secrets,
        consoleOrigin,
        logger,
      }),
    );
    // Before the outbox: a turn that ended sets its thread back now.
    const mentions = await slackMentionTurnEndings({
      consoleOrigin,
      db,
      secretKey,
      catalog,
      slack: slackApi,
      botToken,
      authorization: wireAuthorization({
        db,
        apiUrl: slackApiUrlFrom(environment),
        ...send,
        appStore: createPostgresSlackAppStore(db, secretKey),
        secrets: () => secrets,
        logger,
      }).authorization,
      logger,
      tasks: slackConversationTasks({
        db,
        pool,
        environment,
        logger,
        secretKey,
        catalog,
        slack: slackApi,
        botToken,
        outbox,
        ...send,
      }),
      limit: settings.batchSize,
      // The pass's timeout: a pass still holding a claim then is gone.
      claimMs: 2 * settings.passBudgetMs,
      deadline,
    });
    if (
      mentions.ended + mentions.waiting + mentions.threads + mentions.failed >
      0
    ) {
      logger.info("Slack mention turns pass", mentions);
    }
    const marking = {
      db,
      slack: slackApi,
      botToken,
      logger,
      limit: settings.batchSize,
      deadline,
    };
    await slackRequestMarksStep(marking);
    await slackFinishTellsStep({ ...marking, outbox });
    // An approval wait's direct message the reconciler could not place in a
    // private channel, and a follow-up set there, ask Slack here, where Slack
    // may be asked.
    const members = wireSlackChannelMembers({
      apiUrl: slackApiUrlFrom(environment),
      ...send,
      appStore: createPostgresSlackAppStore(db, secretKey),
      secrets: () => createPostgresSecretStore(db, secretKey),
      store: createPostgresChannelMemberStore(db),
      logger,
    });
    const drainOutbox = (
      by: Pick<
        Parameters<typeof drainSlackOutbox>[0],
        | "batchSize"
        | "leaseMs"
        | "inputHoldMs"
        | "closeLinks"
        | "deadline"
        | "statusesFirst"
        | "queuedOnly"
      >,
    ) =>
      drainSlackOutbox({
        outbox,
        slack: slackApi,
        botToken,
        delivery: tracedSlackDelivery(tracer, delivery),
        foot,
        bindings: createPostgresSurfaceBindingStore(db),
        members,
        sharingOf: slackOutboxSharing({ db, secretKey, slack: slackApi }),
        ...wireOutboxReadChecks(
          {
            db,
            apiUrl: slackApiUrlFrom(environment),
            ...send,
            appStore: createPostgresSlackAppStore(db, secretKey),
            secrets: () => createPostgresSecretStore(db, secretKey),
            logger,
          },
          passOver.signal,
        ),
        readersUntold,
        storeDown: outboxStoreDown,
        logger,
        consoleOrigin,
        dmOpenWait,
        enqueueErrors,
        ...by,
      });
    // The answers of the turns that just ended go now, not after every step
    // below. A backlog waits for the outbox's own step from three quarters of
    // the budget on, so those steps keep their time.
    if (mentions.ended > 0) {
      const sent = await drainOutbox({
        batchSize: settings.batchSize,
        leaseMs: settings.leaseMs,
        deadline: started + settings.passBudgetMs * 0.75,
        queuedOnly: true,
      });
      logger.info("Slack outbox pass", sent);
    }
    // Before the outbox: a follow-up the server let pass, or a wait that ended,
    // leaves its line now.
    const wakeDeps = {
      db,
      secretKey,
      catalog,
      door: members,
      sharingOf: slackSharingNow({ db, secretKey, slack: slackApi }),
      logger,
      claimMs: 2 * settings.passBudgetMs,
    };
    await slackFollowUpStep(
      () =>
        slackFollowUpWakes(wakeDeps)({ limit: settings.batchSize, deadline }),
      logger,
    );
    const linkedKinds = wireLinkedSlackKinds({
      db,
      apiUrl: slackApiUrlFrom(environment),
      ...send,
      appStore: createPostgresSlackAppStore(db, secretKey),
      secrets: () => createPostgresSecretStore(db, secretKey),
      logger,
    });
    await slackFollowUpStep(
      () =>
        slackThreadWaitWakes({
          ...wakeDeps,
          repositoriesOf: agentRepositoriesOn(db, catalog),
          kinds: linkedKinds,
        })({ limit: settings.batchSize, deadline }),
      logger,
      "thread waits",
    );
    await slackChannelIntroductionStep(
      () =>
        slackChannelIntroductions({
          db,
          secretKey,
          catalog,
          members,
          apiUrl: slackApiUrlFrom(environment),
          ...send,
          logger,
          claimMs: 2 * settings.passBudgetMs,
          openForMs: taskProposalOpenForMs(db, logger),
        })({ limit: settings.batchSize, deadline }),
      logger,
    );
    await slackShadowDayStep(
      () => endShadowDays(db, new Date(), settings.batchSize),
      logger,
    );
    await slackPublishNoticeStep(
      () =>
        slackPublishNotices({
          db,
          secretKey,
          members,
          apiUrl: slackApiUrlFrom(environment),
          ...send,
          logger,
        })({ limit: settings.batchSize }),
      logger,
    );
    // A step of its own: a notice that fails or waits on a channel leaves the
    // publisher's direct message its pass.
    await slackPublishNoticeStep(
      () =>
        slackPublishDms({ db, outbox, logger })({ limit: settings.batchSize }),
      logger,
      "DMs",
    );
    // After the publish notices, before the outbox: a welcome it enqueues
    // goes out in this pass, so no welcome waits longer than one pass.
    await slackWelcomeSweepStep(
      () =>
        slackWelcomeSweep({
          db,
          secretKey,
          outbox,
          members,
          apiUrl: slackApiUrlFrom(environment),
          ...send,
          logger,
        })({ limit: settings.batchSize }),
      logger,
    );
    await slackLinkedKindFill({
      accounts: createPostgresLinkedSlackAccountStore(db),
      kinds: linkedKinds,
      logger,
    });
    // Before the outbox, so a line a changed channel writes goes out now.
    await slackChannelKindCheckStep(
      slackChannelKindCheck({
        db,
        secretKey,
        config,
        apiUrl: slackApiUrlFrom(environment),
        ...send,
        logger,
      }),
      logger,
    );
    await checkWaitAuthors({
      store: createPostgresWaitAuthorStore(db),
      ask: (agent, authors) =>
        slackCarriedAuthors({
          db,
          slack: slackApi,
          botToken: (workspaceId, agentId) =>
            agentSlackBotToken(
              { apps: createPostgresSlackAppStore(db, secretKey), secrets },
              workspaceId,
              agentId,
            ),
          authorsOf: async () => authors,
          logger,
        })(agent, null),
      logger,
      limit: settings.batchSize,
    });
    // Before the outbox: an answer Slack does not hold goes again now.
    await settleUnsureAnswers({
      store: createPostgresUnsureAnswerStore(db),
      slack: slackApi,
      botToken,
      logger,
      limit: settings.batchSize,
    });
    // A routines' step that fails is logged and leaves the answers their pass.
    await slackRoutinesThenOutbox(
      config,
      settings,
      logger,
      () =>
        slackRoutineRuns({
          db,
          pool,
          environment,
          logger,
          secretKey,
          catalog,
          outbox,
          claimMs: 2 * settings.passBudgetMs,
          ...send,
        })({ limit: settings.batchSize, deadline }),
      (outboxSettings) =>
        drainOutbox({
          ...outboxSettings,
          deadline,
          statusesFirst: nextStatusesFirst(),
        }),
    );
    return drain;
  } finally {
    passOver.abort();
    await flushSlackSpans(otel);
  }
}
