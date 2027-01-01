import type { ApiRouter } from "../app.ts";
import { consoleRoutes } from "../console-notifier.ts";
import { registerEventRoutes } from "../routes/sessions/events.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Sessions } from "./sessions.ts";
import type { WorkerGateway } from "./worker-gateway.ts";

export type SessionEvents = ReturnType<typeof wireSessionEvents>;

/** The live streams of sessions and of the console. */
export function wireSessionEvents(
  parts: Environment & Databases & Access & Sessions & WorkerGateway,
) {
  const { authorization, sessions, db, notifier, logger, shutdown } = parts;
  const judges = { authorization, hiddenAgentRefs: sessions.hiddenAgentRefs };
  const stream = consoleRoutes({ ...judges, db, notifier, logger, shutdown });
  return { stream };
}

export function sessionEventsRoutes(
  router: ApiRouter,
  parts: Environment & Catalog & Sessions & WorkerGateway & SessionEvents,
) {
  const {
    sessions,
    notifier,
    logger,
    shutdown,
    installationConfig,
    settings,
    stream,
  } = parts;
  registerEventRoutes(router, sessions, {
    wakeup: notifier,
    logger,
    stopWaiting: shutdown.stopWaiting,
    replayBatchBytes: () => installationConfig.get("event_replay_batch_bytes"),
    ...settings.sse,
  });
  stream.routes(router);
}
