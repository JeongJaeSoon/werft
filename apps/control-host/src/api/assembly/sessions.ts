import {
  createPostgresCallerLimitGate,
  createPostgresSessionControl,
  createPostgresSessionFleet,
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresSessionThreadStore,
  createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  newSessionGitHubReaders,
} from "@werft-ai/db";
import {
  createInterruptService,
  createSessionOutputService,
  createSessionService,
} from "@werft-ai/platform";
import { slackOriginWording } from "../../wiring/chat-slack.ts";
import { registerFileRoutes } from "../../wiring/message-files.ts";
import { wireSessionShares } from "../../wiring/session-shares.ts";
import { wireInbox } from "../../wiring/waits.ts";
import type { ApiRouter } from "../app.ts";
import { archivedObjectSource } from "../checkpoints.ts";
import { registerOverviewRoutesOn } from "../overview-wiring.ts";
import { registerSessionShareRoutes } from "../routes/access-control/session-shares.ts";
import { registerCloseRoutes } from "../routes/sessions/close.ts";
import { registerInterruptRoutes } from "../routes/sessions/interrupt.ts";
import { registerPauseRoutes } from "../routes/sessions/pause.ts";
import { registerPendingRoutes } from "../routes/sessions/pending.ts";
import { registerReceiptRoutes } from "../routes/sessions/receipts.ts";
import { registerRestartRoutes } from "../routes/sessions/restart.ts";
import { registerSessionRoutes } from "../routes/sessions/sessions.ts";
import { registerTurnToolCallRoutes } from "../routes/sessions/turn-tool-calls.ts";
import { sessionCleanupRoutes } from "../session-cleanup-routes.ts";
import { wireUsageRoutes } from "../usage-wiring.ts";
import type { Access } from "./access.ts";
import type { Agents } from "./agents.ts";
import type { Catalog } from "./catalog.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { StartWork } from "./start-work.ts";

export type Sessions = ReturnType<typeof wireSessions>;

/** The sessions API's own services. */
export function wireSessions(
  parts: Environment &
    Databases &
    Catalog &
    StartWork &
    CheckpointStorage &
    Access &
    Agents,
) {
  const {
    checkpointStorage,
    db,
    logger,
    neutralize,
    installationConfig,
    executionSeats,
    pool,
    authorization,
    secretKey,
    catalog,
    agents,
    extensionDeps,
    access,
    slackLookups,
    launchableKind,
    sessionPlace,
    tools,
    checkpoints,
    slackReads,
    sessionShares,
  } = parts;
  const archive = archivedObjectSource(checkpointStorage);
  const sessionReader = createPostgresSessionReader(db, {
    logger,
    neutralize,
    archivedEvents: archive,
    line: installationConfig.lineRules(executionSeats),
  });
  const sessionControls = createPostgresSessionControl(db, {
    connect: () => pool.connect(),
    logger,
  });
  const sessions = createSessionService({
    originWording: slackOriginWording,
    authorization,
    inputs: createPostgresSessionUnitOfWork(db, secretKey),
    controls: sessionControls,
    reader: sessionReader,
    catalog,
    releases: { ...agents, ...newSessionGitHubReaders(db) },
    extensions: extensionDeps,
    ...access.sessionChannels(slackLookups.startChannels),
    callerLimits: createPostgresCallerLimitGate(db, logger),
    launchable: (spec) => launchableKind(spec.runtime.kind),
    limits: installationConfig.sessionLimits,
    place: sessionPlace,
    tools,
    fleet: createPostgresSessionFleet(db),
    threads: createPostgresSessionThreadStore(db),
  });
  const sessionOutputs = createSessionOutputService({
    sessions,
    source: checkpoints.outputs,
  });
  const { pendingRequests, ...inboxNotices } = wireInbox(
    slackReads,
    authorization,
  );
  const shares = wireSessionShares(db, { authorization, store: sessionShares });
  const interrupts = createInterruptService({
    authorization,
    store: createPostgresTurnInterrupts(db, { logger }),
  });
  return {
    archive,
    sessionReader,
    sessionControls,
    sessions,
    sessionOutputs,
    pendingRequests,
    inboxNotices,
    shares,
    interrupts,
  };
}

export function sessionsRoutes(
  router: ApiRouter,
  parts: Databases & Catalog & CheckpointStorage & Access & Sessions,
) {
  const {
    sessions,
    sessionOutputs,
    db,
    skillObjects,
    authorization,
    sessionReader,
    shares,
    slackLookups,
    archive,
    catalog,
    counters,
    executionSeats,
    installationConfig,
    pendingRequests,
    interrupts,
  } = parts;
  registerSessionRoutes(router, sessions);
  registerFileRoutes(router, sessionOutputs, db, sessions, skillObjects);
  registerTurnToolCallRoutes(router, {
    authorization,
    reader: sessionReader,
  });
  registerSessionShareRoutes(router, shares, sessions);
  registerOverviewRoutesOn(
    db,
    router,
    authorization,
    slackLookups.startChannels,
  );
  registerPauseRoutes(router, sessions);
  registerCloseRoutes(router, sessions);
  registerReceiptRoutes(router, sessions);
  wireUsageRoutes(router, db, {
    archive,
    authorization,
    catalog,
    counters,
    executionSeats,
    installationConfig,
    startChannels: slackLookups.startChannels,
  });
  registerPendingRoutes(router, pendingRequests);
  registerInterruptRoutes(router, interrupts);
  const stops = createPostgresSessionStops(db);
  registerRestartRoutes(router, authorization, stops, interrupts);
  sessionCleanupRoutes({ db, authorization })(router);
}
