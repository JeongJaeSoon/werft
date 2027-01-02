import { reportComponentAddresses } from "@werft-ai/db/component-addresses";
import { publicUpstreamJudge } from "@werft-ai/platform";
import { wireEgressLedgers } from "../../wiring/egress-ledgers.ts";
import { connectMonitoring } from "../../wiring/monitoring.ts";
import { countingFront } from "../api-metrics.ts";
import type { ApiRouter } from "../app.ts";
import { checkpointObjectRouteSigner } from "../checkpoints.ts";
import { createEgressAuthorizer } from "../egress/egress-authorizer.ts";
import { routeEgressReports } from "../egress/egress-forward.ts";
import { routeEnvironmentWitnesses } from "../egress/environment-witnesses.ts";
import {
  createComponentAddressHandler,
  routeComponentAddresses,
} from "../installation/index.ts";
import { registerMonitoringRoutes } from "../routes/limits/monitoring.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";
import type { GitHubWork } from "./github-work.ts";
import type { Installation } from "./installation.ts";
import type { Settings } from "./settings.ts";
import type { WerftMcp } from "./werft-mcp.ts";
import type { WorkerGateway } from "./worker-gateway.ts";

export type EgressListener = ReturnType<typeof serveEgress>;

export function serveEgress(
  parts: Environment &
    Databases &
    Catalog &
    Access &
    GitHubApp &
    Installation &
    Settings &
    GitHubWork &
    WerftMcp &
    WorkerGateway,
) {
  const {
    db,
    databaseUrl,
    monitoringPipeline,
    secretKey,
    authorization,
    installationConfig,
    connectionNetworkJudged,
    installationOwn,
    counters,
    egressAuthorizer,
    ambiguousPaths,
    pushes,
    packageSecurity,
    environments,
    catalog,
    connectionNetwork,
    logger,
    installationHosts,
    tools,
    github,
    objectStoreUrl,
    addressDb,
    workers,
    storagePressure,
    webReads,
    settingsConsole,
    slackReads,
    githubMcpGrantKey,
    githubMcp,
    werftMcpGrantKey,
    werftMcp,
    checkpointStorage,
    objectStoreAt,
  } = parts;
  const monitoring = connectMonitoring({
    db,
    databaseUrl,
    monitoring: monitoringPipeline,
    secretKey,
    authorization,
    installationConfig,
    network: connectionNetworkJudged,
    own: installationOwn,
    ownFamilies: counters.families,
  });
  const authorizerListener =
    egressAuthorizer === null
      ? undefined
      : Bun.serve({
          hostname: egressAuthorizer.hostname,
          port: egressAuthorizer.port,
          // A session's push may be of any size and goes to the disk as it is
          // read. The proxy, the only caller, holds the rest to theirs.
          maxRequestBodySize: Number.MAX_SAFE_INTEGER,
          fetch: countingFront(ambiguousPaths, counters.authorizerRefusals)(
            "egress-authorizer",
            monitoring.withEgressLogs(
              { token: egressAuthorizer.token },
              pushes.route(
                packageSecurity.route(
                  { token: egressAuthorizer.token },
                  routeEgressReports(
                    {
                      db,
                      logger,
                      installationHosts: () => installationHosts(),
                      tools,
                      github,
                      secretKey,
                      objectStoreUrl,
                      token: egressAuthorizer.token,
                    },
                    routeComponentAddresses(
                      createComponentAddressHandler({
                        asked: environments.runs.asked,
                        // Always a proxy's row: the bearer is the proxy's alone.
                        record: (report) =>
                          reportComponentAddresses(addressDb, {
                            component: "egress-proxy",
                            ...report,
                          }),
                        logger,
                        token: egressAuthorizer.token,
                      }),
                      routeEnvironmentWitnesses(
                        {
                          ...environments.comparisons,
                          sawFiles: environments.runs.sawFiles,
                          witnessed: environments.runs.witnessed,
                          logger,
                          token: egressAuthorizer.token,
                        },
                        createEgressAuthorizer({
                          gateway: {
                            ...workers,
                            ...environments.grants(workers, {
                              catalog,
                              github,
                              privateUpstream: { deny: installationHosts },
                              publicUpstream: {
                                judge: publicUpstreamJudge(connectionNetwork),
                              },
                            }),
                          },
                          logger,
                          storagePressure,
                          // Asked before a proxy writes to a private upstream.
                          privateDeny: () => installationHosts(),
                          webReads: webReads.grants,
                          packagesRedirectHosts: () =>
                            installationConfig.get("packages_redirect_hosts"),
                          ...wireEgressLedgers(
                            settingsConsole.connectionKeyRefused,
                            {
                              ...slackReads,
                              sessionBudget: installationConfig.sessionBudget,
                              counters,
                            },
                          ),
                          ...(githubMcpGrantKey === null
                            ? {}
                            : {
                                githubMcp: {
                                  handle: githubMcp,
                                  grantKey: githubMcpGrantKey,
                                },
                              }),
                          ...(werftMcpGrantKey === null
                            ? {}
                            : {
                                werftMcp: {
                                  handle: werftMcp.handle,
                                  grantKey: werftMcpGrantKey,
                                },
                              }),
                          ...(checkpointStorage === "disabled"
                            ? {}
                            : {
                                objectStore:
                                  checkpointObjectRouteSigner(
                                    checkpointStorage,
                                  ),
                                objectStoreAt,
                              }),
                          token: egressAuthorizer.token,
                        }),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        });
  if (authorizerListener === undefined) {
    logger.warn(
      "Egress authorizer is off (EGRESS_AUTHORIZER_PORT unset); workers cannot reach their provider, repository or object store",
      {},
    );
  } else {
    logger.info("Egress authorizer listening", {
      port: authorizerListener.port,
    });
  }
  return { monitoring, authorizerListener };
}

export function egressListenerRoutes(router: ApiRouter, parts: EgressListener) {
  const { monitoring } = parts;
  registerMonitoringRoutes(router, monitoring.service);
}
