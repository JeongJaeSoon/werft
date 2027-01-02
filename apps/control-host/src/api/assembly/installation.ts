import {
  closeLostCheckpointNotices,
  DatabaseServerAddressesError,
  databaseServerAddresses,
  openLostCheckpointNotices,
} from "@werft-ai/db";
import {
  forgetComponentAddresses,
  reportComponentAddresses,
} from "@werft-ai/db/component-addresses";
import {
  createAddressPool,
  STOP_UNSAID,
  startAddressReports,
} from "../address-reports.ts";
import type { ApiRouter } from "../app.ts";
import { checkpointObjectStoreHost } from "../checkpoints.ts";
import { egressAuthorizerConfigFromEnv } from "../egress/egress-authorizer.ts";
import {
  componentHostNames,
  connectionNetworkCheck,
  createDatabaseAddresses,
  createFirstJudgment,
  createInstallationHosts,
  createInstallationHostsHealth,
  createInstallationStatusReader,
  createProxyAddressReader,
  databaseComponent,
  hostsHealthLog,
  inspectedByDeployment,
  installationHostNames,
  installationHostsBeat,
  objectStoreOnBeat,
  proxyAddressesDirect,
  proxyAddressesEndpoint,
  reportingHostComponents,
  sayingHeld,
  watchWorkspaceDisk,
  writtenAddresses,
} from "../installation/index.ts";
import { createLostCheckpointNoticesAdmin } from "../lost-checkpoint-notices.ts";
import { credentialListNotes } from "../routes/extensions/mcp/workspace-mcp.ts";
import { registerInstallationStatusRoutes } from "../routes/limits/installation-status.ts";
import { registerLostCheckpointNoticeRoutes } from "../routes/limits/lost-checkpoint-notices.ts";
import { workerReportRoutes } from "../worker-report-routes.ts";
import type { Access } from "./access.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type Installation = ReturnType<typeof watchInstallation>;

export function watchInstallation(parts: Environment & Databases & Access) {
  const {
    authorization,
    db,
    installationProfile,
    noDiskQuota,
    keyServiceTrouble,
    logger,
    databaseUrl,
    databases,
    checkpointStorage,
  } = parts;
  const lostCheckpointNoticesAdmin = createLostCheckpointNoticesAdmin({
    authorization,
    store: {
      open: () => openLostCheckpointNotices(db),
      close: (input) => closeLostCheckpointNotices(db, input),
    },
  });
  const workspaceDisk = watchWorkspaceDisk(logger, process.env);
  workspaceDisk.start();
  const installationStatusReader = createInstallationStatusReader({
    authorization,
    status: { profile: installationProfile, no_disk_quota: noDiskQuota },
    // Declared with the hosts below; read only once a request comes.
    installationHosts: () => hostsHealth.state(),
    keyServiceTrouble,
    workspaceDisk: workspaceDisk.read,
  });
  for (const note of credentialListNotes(process.env)) logger.warn(note);
  // The egress proxy's authorizer, on a port of its own that no worker
  // allowlist names. Read before anything listens, so a half-set pair stops the
  // process instead of starting an API whose workers cannot reach their provider.
  const egressAuthorizer = egressAuthorizerConfigFromEnv(process.env);
  // Kept off every upstream registered as private, at registration and in
  // each grant's deny list. A value that names no host stops the start.
  const componentHosts = componentHostNames(process.env);
  if (componentHosts === null) {
    logger.warn(
      "INSTALLATION_COMPONENT_HOSTS is not set: nothing private is registered or granted; compose and the chart set it",
      {},
    );
  }
  // The components whose processes report their own addresses. A name the
  // component list does not hold stops the start; with none named the API
  // starts, warns and opens nothing private.
  const reportingComponents = reportingHostComponents(
    process.env,
    componentHosts,
  );
  const reportingHosts =
    reportingComponents === null ? null : [...reportingComponents.keys()];
  if (componentHosts !== null && reportingHosts === null) {
    logger.warn(
      "INSTALLATION_REPORTING_HOSTS is not set: nothing private is registered or granted; compose and the chart set it",
      {},
    );
  }
  // Where each egress proxy process is asked for its own addresses, under the
  // authorizer's bearer. With no place to ask, or no bearer to ask under, the
  // API starts, warns and opens nothing private.
  const proxyAddresses = proxyAddressesEndpoint(process.env, reportingHosts);
  if (
    reportingHosts !== null &&
    (proxyAddresses === null || egressAuthorizer === null)
  ) {
    logger.warn(
      "INSTALLATION_PROXY_ADDRESSES_URL or the egress authorizer is not set: nothing private is registered or granted; compose and the chart set both",
      {},
    );
  }
  // Off the pool requests are served from: a request reads the reports while
  // it holds a connection of that pool (an MCP token is refreshed inside a
  // transaction), and on that pool ten of those would wait on one another.
  // Two: one read goes on beside one write a slow database holds; behind two
  // writes a read waits for one to come free, 2 seconds at most.
  const addressPool = createAddressPool(
    databaseUrl,
    logger,
    "api-addresses",
    2,
  );
  const addressDb = databases.open(addressPool);
  // This process's own, for the other replicas: a name gives each one address.
  const addressReports = startAddressReports({
    report: async (report) => {
      await reportComponentAddresses(addressDb, {
        component: "api",
        ...report,
      });
    },
    failed: (error) =>
      logger.warn(
        "Own addresses not reported; nothing private is registered or granted by a replica that cannot tell them",
        // The name alone: a failed query's message spells out its parameters.
        { error: error instanceof Error ? error.name : "error" },
      ),
    unsaid: (error) =>
      logger.warn(STOP_UNSAID, {
        error: error instanceof Error ? error.name : "error",
      }),
  });
  // Rows last reported over an hour ago: processes long gone, and read by
  // nothing since five minutes after that report.
  setInterval(
    () => void forgetComponentAddresses(addressDb, 60 * 60_000).catch(() => {}),
    10 * 60_000,
  ).unref();
  // Where the database is one of the installation's own services, its server
  // says nothing of itself and its name answers with one address: its
  // addresses are read from the server whenever the hosts are told. A
  // database the deployment does not run is held off by name and answer.
  const databaseHost = databaseComponent(databaseUrl, componentHosts);
  if (databaseHost === null) {
    logger.info(
      "The database server's addresses are not read: DATABASE_URL names none of this installation's components, so the database is held off by its name and what the name answers with",
      {},
    );
  } else {
    logger.info(
      "The database server's addresses are read whenever this installation's hosts are told: DATABASE_URL names one of its components",
      { component: databaseHost },
    );
  }
  const hostsHealth = createInstallationHostsHealth(hostsHealthLog(logger));
  const databaseAddresses =
    databaseHost === null
      ? null
      : createDatabaseAddresses({
          read: () => databaseServerAddresses(addressDb),
          changed: (addresses) =>
            logger.info("The database server's addresses, as it lists them", {
              addresses,
            }),
          failed: (problem) => {
            logger.warn(
              "The database server's addresses could not be read; nothing private is registered or granted until they are",
              { problem },
            );
          },
        });
  // The proxies' silence told on every ask and cleared once they all answer.
  const toldEachAsk =
    (
      ask: (
        addresses: readonly string[],
        heard?: (said: readonly string[]) => void,
      ) => Promise<readonly string[] | null>,
    ): typeof ask =>
    async (addresses, heard) => {
      const said = await ask(addresses, heard);
      if (said === null) hostsHealth.noted("egress_proxy_silent");
      else hostsHealth.cleared("egress_proxy_silent");
      return said;
    };
  const askInstallationHosts = createInstallationHosts({
    // Null when the deployment names none: no private upstream then.
    components: componentHosts,
    reporting: reportingHosts,
    // With nowhere to ask the proxies, or no bearer to ask under, what to
    // ask cannot be told, and neither can the list.
    direct:
      proxyAddresses === null || egressAuthorizer === null
        ? null
        : [
            ...(databaseAddresses === null
              ? []
              : [
                  // Told on every ask, not only when the problem changes: a
                  // cause that cleared must give way to one that stays.
                  () =>
                    databaseAddresses.read().then(
                      (addresses) => {
                        hostsHealth.cleared("database_function_refused");
                        hostsHealth.cleared("database_addresses_unreadable");
                        return addresses;
                      },
                      (error: unknown) => {
                        if (error instanceof DatabaseServerAddressesError) {
                          hostsHealth.noted(
                            error.problem === "refused"
                              ? "database_function_refused"
                              : "database_addresses_unreadable",
                          );
                        }
                        throw error;
                      },
                    ),
                ]),
            proxyAddressesDirect({
              host: proxyAddresses.host,
              ask: toldEachAsk(
                createProxyAddressReader({
                  port: proxyAddresses.port,
                  token: egressAuthorizer.token,
                  unsaid: (reason) => {
                    logger.warn(
                      "An egress proxy did not say its own addresses; nothing private is registered or granted until every one does",
                      { reason },
                    );
                  },
                }),
              ),
            }),
          ],
    ...writtenAddresses(addressDb, logger),
    // A name answers only with its own component's processes: a row a killed
    // process of another component left covers nothing under this name.
    ...(reportingComponents === null
      ? {}
      : { componentOf: reportingComponents }),
    self: "api",
    inspected: inspectedByDeployment(process.env),
    uninspected: () => {
      hostsHealth.noted("address_unreported");
      logger.warn(
        "No running scheduler reports the addresses of the containers that report none; nothing private is registered or granted until one does",
        {},
      );
    },
    unreported: (host) => {
      hostsHealth.noted("address_unreported");
      logger.warn(
        "An installation component answers with an address no process reported; nothing private is registered or granted until one does",
        { host },
      );
    },
    overflowed: () => hostsHealth.noted("too_many_hosts"),
    unanswered: (host, reason, held) => {
      if (!held) hostsHealth.noted("component_unresolved");
      logger.warn(
        `An installation host did not answer; ${held ? "it is held off at the addresses it answered with in the last five minutes, and nothing private is granted once those lapse" : "nothing private is registered or granted until it does"}`,
        { host, reason },
      );
    },
    names: [
      ...new Set([
        ...installationHostNames(process.env),
        // The object store as its signer addresses it: with no endpoint set
        // that is the bucket's own name at AWS, which a private zone may
        // answer with an address inside.
        ...(checkpointStorage === "disabled"
          ? []
          : [checkpointObjectStoreHost(checkpointStorage)]),
      ]),
    ],
  });
  // Every ask is watched for how long hosts go untold; a throw is untold too.
  const installationHosts: typeof askInstallationHosts = async (watch) => {
    let list: readonly string[] | null = null;
    try {
      list = await askInstallationHosts(watch);
      return list;
    } finally {
      hostsHealth.listed(list);
    }
  };
  // Asked once now, so a list that never comes is timed from the start.
  void installationHosts().catch(() => {});
  // Asked on a timer too, not only when a private grant is: a replica that
  // has given none for a while still learns the addresses its hosts hold, and
  // so keeps one denied for the five minutes after the name leaves it.
  setInterval(() => void installationHosts().catch(() => {}), 30_000).unref();
  // The object store's own grant: its host judged on the hosts' beat, and left
  // off the installation's hosts it denies.
  const objectStoreAt =
    checkpointStorage === "disabled"
      ? undefined
      : objectStoreOnBeat(
          checkpointObjectStoreHost(checkpointStorage),
          checkpointStorage.endpoint,
          askInstallationHosts,
        );
  const firstJudgment = createFirstJudgment({
    hosts: installationHosts,
    health: hostsHealth,
    objectStore: objectStoreAt,
    tellable: proxyAddresses !== null && egressAuthorizer !== null,
    inspected: inspectedByDeployment(process.env),
    logger,
  });
  // Untold, they are asked again on the watch's beat rather than half a minute
  // on: a component that reported just after the first ask is not called stuck.
  const hostsBeat = installationHostsBeat(hostsHealth, firstJudgment.ask);
  setInterval(() => void hostsBeat(), 5_000).unref();
  // Where the database could not tell the hosts, a refusal says why.
  const connectionNetworkJudged = connectionNetworkCheck(
    installationHosts,
    undefined,
    (error) => {
      if (!(error instanceof DatabaseServerAddressesError)) return null;
      return error.problem === "refused"
        ? "database_function_refused"
        : "database_addresses_unreadable";
    },
  );
  const connectionNetwork = sayingHeld(connectionNetworkJudged, logger);
  /** The installation's own hosts as keys; null while they cannot be told. */
  const installationOwn = async (): Promise<ReadonlySet<string> | null> => {
    const own = await installationHosts();
    return own === null ? null : new Set(own);
  };
  return {
    lostCheckpointNoticesAdmin,
    installationStatusReader,
    egressAuthorizer,
    proxyAddresses,
    addressPool,
    addressDb,
    addressReports,
    hostsHealth,
    installationHosts,
    objectStoreAt,
    firstJudgment,
    connectionNetworkJudged,
    connectionNetwork,
    installationOwn,
  };
}

export function installationRoutes(
  router: ApiRouter,
  parts: Environment & Databases & Access & Installation,
) {
  const {
    lostCheckpointNoticesAdmin,
    installationStatusReader,
    db,
    authorization,
    objectStoreUrl,
  } = parts;
  registerLostCheckpointNoticeRoutes(router, lostCheckpointNoticesAdmin);
  registerInstallationStatusRoutes(router, installationStatusReader);
  workerReportRoutes({ db, authorization, objectStoreUrl })(router);
}
