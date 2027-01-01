import {
  createPostgresSettingsDocumentStore,
  createRepositoryNetworkCarry,
} from "@werft-ai/db";
import { createSettingsConsoleService } from "@werft-ai/platform";
import {
  rereadOf,
  wireSettingsTransfer,
} from "../../wiring/settings-transfer.ts";
import type { ApiRouter } from "../app.ts";
import { egressDestinationRoutes } from "../egress/egress-destination-routes.ts";
import {
  carryOperatorPrivateOnStart,
  privateConnectionOutbound,
} from "../installation/index.ts";
import {
  carriedPrivateHostsFromEnv,
  connectionEndpointProblem,
  publicConnectionOutbound,
} from "../routes/extensions/mcp/workspace-mcp.ts";
import {
  registerInstallationSettingsRoutes,
  registerSettingsConsoleRoutes,
} from "../routes/sessions/installation-settings.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Extensions } from "./extensions.ts";
import type { Installation } from "./installation.ts";

export type Settings = ReturnType<typeof wireSettings>;

/** The settings document: its console, its transfer and what is carried into it. */
export function wireSettings(
  parts: Environment & Databases & Catalog & Access & Installation & Extensions,
) {
  const {
    db,
    secretKey,
    catalogRegistry,
    logger,
    authorization,
    connectionNetwork,
    objectStoreUrl,
    installationOwn,
    installationHosts,
    connectionNetworkJudged,
    mcpStores,
    workspaceMcp,
    shutdown,
  } = parts;
  const settingsDocumentStore = createPostgresSettingsDocumentStore(
    db,
    secretKey,
  );
  const rereadSettings = rereadOf(catalogRegistry, logger);
  const settingsTransfer = wireSettingsTransfer({
    db,
    authorization,
    store: settingsDocumentStore,
    reread: rereadSettings,
    network: connectionNetwork,
    objectStoreUrl,
  });
  const settingsConsole = createSettingsConsoleService({
    authorization,
    store: settingsDocumentStore,
    leftOut: () => catalogRegistry.settings?.left_out ?? [],
    secretStoreOn: true,
    reread: rereadSettings,
    endpointNetwork: connectionNetwork,
    discovery: {
      connection: (id) => catalogRegistry.settings?.connections[id],
      urlProblem: connectionEndpointProblem,
      // A connection saved before its network was recorded counts as public.
      http: publicConnectionOutbound(installationOwn),
      publicHttp: publicConnectionOutbound(installationOwn),
      privateHttp: privateConnectionOutbound(installationHosts),
      log: (fields) => logger.info("Connection model list read", fields),
      caughtUp: () => catalogRegistry.caughtUp(),
    },
  });
  // Not awaited: each name is resolved, and until a row is carried it is held
  // as a public one. Both passes end on shutdown (wired below).
  const carryStop = new AbortController();
  carryOperatorPrivateOnStart({
    logger,
    privateHosts: carriedPrivateHostsFromEnv(process.env),
    // Unlogged: the pass asks again until the hosts can be told.
    network: connectionNetworkJudged,
    stop: carryStop.signal,
    reread: rereadSettings,
    connections: {
      rows: () => settingsDocumentStore.listRows("connection"),
      carry: (id) => settingsDocumentStore.carryOperatorPrivate(id),
    },
    mcpServers: {
      rows: () => mcpStores.store.unjudged(),
      carry: mcpStores.store.carryOperatorPrivate,
    },
    // The same for repositories' git hosts.
    repositories: createRepositoryNetworkCarry(db),
  });
  void workspaceMcp.readUnreadAgentTools();
  shutdown.stopWaiting.addEventListener("abort", () => carryStop.abort(), {
    once: true,
  });
  return { settingsTransfer, settingsConsole };
}

export function settingsRoutes(
  router: ApiRouter,
  parts: Environment & Databases & Access & Installation & Settings,
) {
  const {
    settingsTransfer,
    settingsConsole,
    db,
    authorization,
    connectionNetwork,
    objectStoreUrl,
    secretKey,
  } = parts;
  registerInstallationSettingsRoutes(router, settingsTransfer);
  registerSettingsConsoleRoutes(router, settingsConsole);
  egressDestinationRoutes({
    db,
    authorization,
    network: connectionNetwork,
    objectStoreUrl,
    secretKey,
  })(router);
}
