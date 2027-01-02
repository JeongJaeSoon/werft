import { EGRESS_TURN_STOPPED_REASON } from "@werft-ai/contracts";
import {
  createPostgresMcpEgressStore,
  createPostgresSessionTitleStore,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  recordEgressAccess,
} from "@werft-ai/db";
import { sessionPackagesSwitch } from "@werft-ai/db/package-security";
import {
  conversationCallGates,
  createSessionTitler,
  createWorkerGateway,
  publicUpstreamJudge,
  werftMcpToolNames,
} from "@werft-ai/platform";
import { wireEnvironments } from "../../wiring/environments.ts";
import { wireAppBotUsers } from "../../wiring/github-api.ts";
import { wirePackageSecurity } from "../../wiring/package-security.ts";
import { waitWorkerHold } from "../../wiring/waits.ts";
import { wireMcpEgress } from "../../wiring/workspace-mcp.ts";
import type { ApiRouter } from "../app.ts";
import {
  installedGatewayRuntimes,
  restorableRuntimesFromEnv,
} from "../catalog-config.ts";
import { sessionTitleUrl } from "../egress/egress-authorizer.ts";
import {
  egressTrustSource,
  workerAnswerLogs,
  workerRequestJudges,
  workerStores,
} from "../gateway-wiring.ts";
import { oneHostOutbound } from "../outbound-http.ts";
import { packagesMinReleaseAgeDaysOf } from "../packages-config.ts";
import { startSessionNotifier } from "../session-notifier.ts";
import { workerPodEnrollment } from "../worker-pods.ts";
import type { Access } from "./access.ts";
import type { Achievements } from "./achievements.ts";
import type { Catalog } from "./catalog.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { ConversationTurns } from "./conversation-turns.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Extensions } from "./extensions.ts";
import type { GitHubApp } from "./github-app.ts";
import type { GitHubWork } from "./github-work.ts";
import type { Installation } from "./installation.ts";
import type { Sessions } from "./sessions.ts";
import type { StartWork } from "./start-work.ts";
import type { WerftMcp } from "./werft-mcp.ts";

export type WorkerGateway = ReturnType<typeof wireWorkerGateway>;

export function wireWorkerGateway(
  parts: Environment &
    Databases &
    Catalog &
    StartWork &
    CheckpointStorage &
    Access &
    GitHubApp &
    Installation &
    Extensions &
    GitHubWork &
    Achievements &
    WerftMcp &
    ConversationTurns,
) {
  const {
    db,
    judgeEgressUrl,
    logger,
    databaseUrl,
    beats,
    secretKey,
    telemetry,
    authorization,
    catalog,
    neutralize,
    extensionBundles,
    checkpoints,
    githubMcpStore,
    sessionShares,
    slackChannelMembers,
    consoleOrigin,
    webReads,
    github,
    repositoryAttachmentStore,
    repositoryPinStore,
    tools,
    agentMemory,
    slackFiles,
    sessionAttribution,
    commitAttributions,
    githubResolver,
    access,
    workspaceMcp,
    connectionNetwork,
    installationHosts,
    hostsHealth,
    proxyAddresses,
    githubMcpGrantKey,
    pushes,
    werftMcpGrantKey,
    werftMcp,
    installationConfig,
    achievements,
    judgeConnections,
    catalogRegistry,
    conversationCallStore,
    executionSeats,
    shutdown,
    counters,
  } = parts;
  const titleStore = createPostgresSessionTitleStore(db);
  const titleEgressUrl = sessionTitleUrl(judgeEgressUrl, proxyAddresses);
  if (titleEgressUrl === null) {
    logger.info(
      "No model names a session: neither SESSION_TITLE_EGRESS_URL nor INSTALLATION_PROXY_ADDRESSES_URL is set",
      {},
    );
  }
  // Wakes SSE streams and waiting worker polls on NOTIFY. Both still re-read on
  // a clock of their own, so a listener that is down only adds latency.
  const notifier = startSessionNotifier(databaseUrl, db, logger);
  const packageSecurity = wirePackageSecurity({
    db,
    logger,
    gate: github,
    minReleaseAgeDays: packagesMinReleaseAgeDaysOf(installationConfig),
    blocked: counters.packagesBlocked.add,
  });
  const environments = wireEnvironments(db, packageSecurity.judging);
  const workers = createWorkerGateway({
    preparedEnvironment: environments.start,
    work: createPostgresWorkerUnitOfWork(db, { logger, beats, secretKey }),
    ...installedGatewayRuntimes,
    wakeup: notifier,
    holdUntil: waitWorkerHold(db),
    telemetry,
    pods: workerPodEnrollment({ db, logger, environment: process.env }),
    egressTrust: egressTrustSource(db, secretKey, logger),
    authorization,
    catalog,
    restorableRuntimes: restorableRuntimesFromEnv(process.env),
    neutralize,
    ...(extensionBundles === undefined ? {} : { extensions: extensionBundles }),
    // The storage-backed verifier: a checkpoint is promoted only after its
    // manifest, objects and workspace bundle were read back from S3 (checked by
    // git), and the pointer itself advances inside the turn's own transaction.
    checkpoints: checkpoints.verifier,
    checkpointProtocol: checkpoints.protocol,
    pending: createPostgresWorkerPendingStore(db, logger),
    ...workerRequestJudges(
      githubMcpStore,
      { db, sessions: sessionShares, channelMembers: slackChannelMembers },
      consoleOrigin,
      webReads.notAsked,
    ),
    github,
    attachments: repositoryAttachmentStore,
    repositoryPins: repositoryPinStore,
    ...workerStores(db, logger, tools),
    memory: agentMemory,
    ...slackFiles.gateway,
    attribution: {
      store: sessionAttribution,
      ledger: commitAttributions,
      consoleOrigin,
      appBotUserId: wireAppBotUsers({ logger }),
      commitPin: {
        resolver: githubResolver,
        onFailed: (failure) =>
          logger.warn("Commit author pin not made at claim", failure),
      },
    },
    mcp: createPostgresMcpEgressStore(db),
    workspaceMcp: {
      ...wireMcpEgress(db, logger, access, authorization, workspaceMcp, tools),
      publicUpstream: { judge: publicUpstreamJudge(connectionNetwork) },
    },
    privateUpstream: {
      deny: installationHosts,
    },
    publicUpstream: {
      judge: publicUpstreamJudge(connectionNetwork),
      stuck: () => {
        const state = hostsHealth.state();
        return hostsHealth.isStuck() && state.state === "pending"
          ? { cause: state.cause }
          : null;
      },
    },
    ...workerAnswerLogs(logger),
    onTurnStopped: (refused) =>
      logger.info("Egress refused: turn stopped", {
        session_id: refused.sessionId,
        attempt_id: refused.attemptId,
        purpose: refused.purpose,
        reason_code: EGRESS_TURN_STOPPED_REASON,
      }),
    onModelCutError: (error, cut) =>
      logger.error("Model cut note not recorded", {
        session_id: cut.sessionId,
        attempt_id: cut.attemptId,
        error: error instanceof Error ? error.name : "error",
      }),
    ...(githubMcpGrantKey === null
      ? {}
      : { githubMcp: { store: githubMcpStore, grantKey: githubMcpGrantKey } }),
    gitPushGrantKey: pushes.grantKey,
    ...(werftMcpGrantKey && {
      werftMcp: {
        grantKey: werftMcpGrantKey,
        tools: werftMcpToolNames(werftMcp.parts),
      },
    }),
    packagesMinReleaseAgeDays: packagesMinReleaseAgeDaysOf(installationConfig),
    packagesSwitch: (sessionId) => sessionPackagesSwitch(db, sessionId),
    recordEgressAccess: (access) => recordEgressAccess(db, access),
    judgments: {
      store: achievements.egress,
      upstream: judgeConnections.upstream,
      network: judgeConnections.network,
    },
    settingsCaughtUp: () => catalogRegistry.caughtUp(),
    meteredCalls: conversationCallGates(conversationCallStore),
    ...(titleEgressUrl === null
      ? {}
      : {
          titles: {
            store: titleStore,
            titler: createSessionTitler({
              store: titleStore,
              catalog,
              egressUrl: titleEgressUrl,
              http: oneHostOutbound(titleEgressUrl, { private: true }),
              enabled: () => installationConfig.get("session_title_by_model"),
              onError: (error, context) =>
                logger.warn(
                  "Session title not generated; the derived one stays",
                  {
                    session_id: context.sessionId,
                    error,
                  },
                ),
            }),
          },
        }),
    options: {
      sessionBudget: installationConfig.sessionBudget,
      ...installationConfig.checkpointSettings(),
      ...installationConfig.turnSettings(executionSeats),
      // The worker waits this long for an answer to a registered request.
      pendingTtlMs: async () =>
        (await installationConfig.get("pending_request_ttl_sec")) * 1000,
      timedPark: installationConfig.timedPark,
      stopWaiting: shutdown.stopWaiting,
      leaving: () => shutdown.leaving(),
    },
  });
  return { notifier, workers, packageSecurity, environments };
}

export function workerGatewayRoutes(
  router: ApiRouter,
  parts: Access & GitHubApp & Sessions & WorkerGateway,
) {
  const { packageSecurity, authorization, sessions, environments, github } =
    parts;
  packageSecurity.screenRoutes(router, authorization, sessions);
  environments.screenRoutes(router, { authorization, sessions, gate: github });
}
