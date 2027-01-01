import {
  API_READINESS_REQUIRED_ENV,
  apiReadinessConfigProblems,
} from "../api-settings.ts";
import { createApiApp } from "../app.ts";
import { DatabaseApiKeyStore } from "../keys.ts";
import { serveApiApp } from "../listeners.ts";
import { createProbePool } from "../pool.ts";
import { createReadinessProbe } from "../readiness.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Extensions } from "./extensions.ts";
import type { Installation } from "./installation.ts";
import type { People } from "./people.ts";
import { registerPublicRoutes, registerRoutes } from "./routes.ts";
import type { Sessions } from "./sessions.ts";

export type PublicApi = ReturnType<typeof servePublicApi>;

/** The API people, keys and webhooks call. */
export function servePublicApi(
  parts: Environment &
    Databases &
    Catalog &
    Access &
    Sessions &
    Installation &
    Extensions &
    People &
    Parameters<typeof registerPublicRoutes>[1] &
    Parameters<typeof registerRoutes>[1],
) {
  const {
    databaseUrl,
    logger,
    ambiguousPaths,
    shutdown,
    listener,
    db,
    identity,
    authorization,
    sessions,
    profiles,
    skills,
    counters,
    settings,
    noDiskQuota,
    installationConfig,
    firstJudgment,
  } = parts;
  const probePool = createProbePool(databaseUrl, logger);
  const app = createApiApp({
    ...listener,
    keyStore: new DatabaseApiKeyStore(db),
    identity,
    authorization,
    hiddenAgentRefs: sessions.hiddenAgentRefs,
    photoVersions: profiles.photoVersions,
    skillUploads: skills !== undefined,
    slackEventResponses: counters.slackEventResponses,
    registerPublicRoutes: (router) => registerPublicRoutes(router, parts),
    registerRoutes: (router) => registerRoutes(router, parts),
    webDistDir: settings.webDistDir,
    readiness: shutdown.readiness(
      createReadinessProbe({
        db: probePool,
        requiredEnv: API_READINESS_REQUIRED_ENV,
        noDiskQuota,
        // A blocked key stays out: the owner fixes it in the console, which
        // a not-ready API would keep them from reaching.
        configProblems: (environment) => [
          ...apiReadinessConfigProblems(environment),
          ...(installationConfig.loaded()
            ? []
            : ["installation config not read yet"]),
          ...firstJudgment.problems(),
        ],
        authorizationPending: firstJudgment.pending,
      }),
    ),
  });
  // Bun resets a connection that has been idle for 10 seconds (default), and a
  // reset carries no status, no request id and no retry hint. A /v1 request runs
  // several database stages in sequence (key lookup, pool wait, BEGIN,
  // statements, ROLLBACK), each bounded by its own pool timeout but together
  // longer than 10 seconds. The app drives the clock through setIdleTimeout:
  // above REQUEST_DEADLINE_MS around database work (deadline.ts answers 503
  // first), on while it ingests a body (under BODY_DEADLINE_MS), and back to
  // the default once the response is decided.
  const server = serveApiApp(app, {
    listener: "api",
    port: Number(process.env.PORT ?? 3000),
    guard: ambiguousPaths,
    shutdown,
  });
  // With PORT=0 the OS picks the port; this line is the only place it shows.
  logger.info("API listening", { port: server.port });
  return { probePool, server };
}
