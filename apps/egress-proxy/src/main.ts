import { parseArgs } from "node:util";
import { type LogRecord, logUncaught } from "@werft-ai/system/log-record";

import { startAccessReports } from "./access-report.ts";
import { startAddressReports } from "./address-report.ts";
import { createWaitRoom } from "./admission.ts";
import { type EgressProxyConfig, egressProxyConfigFromEnv } from "./config.ts";
import { createConnectionRequests } from "./connection-request.ts";
import {
  addressKeys,
  addressMemory,
  type CredentialProxyOptions,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
  startCredentialProxy,
} from "./credential.ts";
import type { EgressGrant } from "./credential-grant.ts";
import {
  createDenialReporter,
  createMcpServerRefusalReporter,
  createMcpToolListReporter,
  type EgressDenial,
  type McpServerRefusal,
} from "./denial-report.ts";
import { drainThenStop } from "./drain.ts";
import { createEgressWho, type EgressWho } from "./egress-identity.ts";
import { createEnvironmentFiles } from "./environment-files.ts";
import {
  createEnvironmentWitness,
  createRefusalJournal,
  type RefusalJournal,
} from "./environment-witness.ts";
import { createForwardAllow, type ForwardAllow } from "./forward-allow.ts";
import { createLeafCerts } from "./leaf-certs.ts";
import { startLogLines } from "./log-lines.ts";
import {
  createProxyLogger,
  type ProxyLogger,
  proxyIdentity,
  proxyStderrLogger,
} from "./logger.ts";
import {
  createModelCallReporter,
  type ModelCall,
} from "./model-call-report.ts";
import {
  connectionRoomBytesFor,
  connectionsWithin,
  openFileLimitAtStart,
} from "./open-files.ts";
import {
  startAdvisorySource,
  startFetchedFileSource,
  startToolVersionSource,
} from "./package-security/advisory-source.ts";
import { createPackageAllowanceReader } from "./package-security/allowances.ts";
import { createDefaultBranchReader } from "./package-security/default-branch.ts";
import { createPackageHoldReporter } from "./package-security/package-hold-report.ts";
import { createPackageInstallReporter } from "./package-security/package-install-report.ts";
import {
  type EgressProxyOptions,
  startEgressProxy,
  systemResolver,
} from "./proxy.ts";
import {
  type BodyRoom,
  bodyRoomsAtStart,
  connectionMibFor,
  containerMemoryMib,
  queueRoomMibFor,
  queueRssMibOf,
} from "./request-bodies.ts";
import { startRequestEnds } from "./request-ends.ts";
import { createToldReporter, type TellAgent } from "./told-report.ts";
import type { McpToolList } from "./tool-list-report.ts";

const MIB = 1024 * 1024;
/** How long a stop waits for the last model call records to reach the api. */
const MODEL_CALLS_CLOSE_MS = 2_000;
/** How long a stop waits for the last log lines to reach the api. */
const LINES_CLOSE_MS = 1_000;

/**
 * The only container on the worker network with a route off it. Workers
 * reach it through `HTTP_PROXY`/`HTTPS_PROXY`; everything it will not
 * forward is unreachable from a worker, because nothing else is. The
 * credential routes, when configured, are where a worker's provider and
 * repository calls pick up the credentials it never holds.
 */
export async function main(
  environment: NodeJS.ProcessEnv = process.env,
  /** `drainCapMs`: how long a stop waits for the calls under way. */
  stopping: { drainCapMs?: number | undefined } = {},
): Promise<{ readonly port: number; stop(): void | Promise<void> }> {
  const { drainCapMs } = stopping;
  const config = egressProxyConfigFromEnv(environment);
  const loggerTo = (forward?: (record: LogRecord) => void) =>
    createProxyLogger(
      config.logLevel,
      undefined,
      proxyIdentity(environment),
      config.logFormat,
      forward,
    );
  const lines =
    config.credential === null
      ? null
      : startLogLines({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          local: loggerTo(),
        });
  const logger = loggerTo(lines?.write);
  if (config.gateway === null) {
    logger.warn(
      "The worker gateway is https; workers' calls to the control API stand in line with all other work",
      {},
    );
  }
  const { rooms, connections, queueRoomMib } = sizedFromMemory(
    containerMemoryMib(),
    openFileLimitAtStart(),
    config.credential === null ? null : config.bodyRoomMib,
    logger,
  );
  // A workspace's allowed addresses are told by the same authorizer.
  const forwardAllow =
    config.credential === null
      ? null
      : createForwardAllow({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
          resolve: systemResolver,
          rules: {
            addressKeys,
            addressMemory,
            denyOf,
            installationHosts,
            installationRefusal,
            privateRefusal,
          },
        });
  const who =
    config.credential === null
      ? undefined
      : createEgressWho({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
        });
  // Through the authorizer the credential routes ask: without one, a
  // refusal is answered and reported to nobody.
  const reportDenial =
    config.credential === null
      ? undefined
      : createDenialReporter({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
        });
  const packages =
    config.credential === null
      ? null
      : await packageSecurity({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
        });
  const modelCalls =
    config.credential === null
      ? null
      : createModelCallReporter({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
        });
  const refusals = createRefusalJournal();
  const environmentFiles =
    config.credential === null || forwardAllow === null || packages === null
      ? null
      : createEnvironmentFiles({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
          journal: refusals,
          forwardAllow,
          fetchedFiles: packages.fetchedFiles,
        });
  const options = listenerOptions(config, {
    logger,
    refusals,
    connections,
    queueRoomMib,
    rooms,
    ...(forwardAllow === null ? {} : { forwardAllow }),
    ...(who === undefined ? {} : { who }),
    ...(reportDenial === undefined ? {} : { reportDenial }),
    ...(packages === null ? {} : { packages: packages.routes }),
    ...(modelCalls === null ? {} : { reportModelCall: modelCalls }),
    ...(config.credential === null
      ? {}
      : {
          reportMcpServerRefusal: createMcpServerRefusalReporter({
            authorizerUrl: config.credential.authorizerUrl,
            token: config.credential.authorizerToken,
            logger,
          }),
          reportMcpToolList: createMcpToolListReporter({
            authorizerUrl: config.credential.authorizerUrl,
            token: config.credential.authorizerToken,
            logger,
          }),
          tellAgent: createToldReporter({
            authorizerUrl: config.credential.authorizerUrl,
            token: config.credential.authorizerToken,
            logger,
          }),
        }),
  });
  const access =
    config.credential === null
      ? null
      : startAccessReports({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
        });
  const ends =
    config.credential === null
      ? null
      : startRequestEnds({
          authorizerUrl: config.credential.authorizerUrl,
          token: config.credential.authorizerToken,
          logger,
        });
  const forward = await startEgressProxy({
    ...options.forward,
    ...(environmentFiles === null ? {} : { environmentFiles }),
    ...(access === null ? {} : { access }),
    ...(ends === null ? {} : { ends }),
    // The certificates a tunnel's TLS is ended with where an entry narrows
    // its address, signed by the same authorizer for a key made here.
    ...(config.credential === null
      ? {}
      : {
          leaves: createLeafCerts({
            authorizerUrl: config.credential.authorizerUrl,
            token: config.credential.authorizerToken,
            logger,
          }),
        }),
  });
  if (
    config.credential === null ||
    options.credential === null ||
    packages === null ||
    modelCalls === null ||
    environmentFiles === null
  ) {
    logger.warn(
      "Credential routes are off (EGRESS_AUTHORIZER_URL unset); workers cannot reach their provider or repository",
      {},
    );
    return {
      port: forward.port,
      stop: () =>
        drainThenStop({
          credential: null,
          forward,
          logger,
          capMs: drainCapMs,
        }),
    };
  }
  const credential = startCredentialProxy({
    ...options.credential,
    ...(access === null ? {} : { access }),
  });
  // Every address of this proxy, for the API to hold off a private
  // upstream: on a network the API shares, its name answers with one alone.
  const reports = startAddressReports({
    authorizerUrl: config.credential.authorizerUrl,
    token: config.credential.authorizerToken,
    logger,
    asked: createEnvironmentWitness({
      authorizerUrl: config.credential.authorizerUrl,
      token: config.credential.authorizerToken,
      logger,
      journal: refusals,
      files: environmentFiles,
      installsTold: packages.routes.reportPackageInstall.settled,
    }),
  });
  return {
    port: forward.port,
    // The word that this proxy stopped goes out once its calls ended, while
    // it still answers: said before, the API lists no installation host and
    // holds every new model call; said after the listeners closed, a proxy
    // killed in between would leave a row that stands for whatever takes its
    // address.
    async stop(): Promise<void> {
      await drainThenStop({
        credential,
        forward,
        logger,
        capMs: drainCapMs,
        beforeClose: reports.stop,
      });
      await access?.stop();
      await ends?.stop();
      forwardAllow?.stop();
      environmentFiles.stop();
      // The calls this stop cut are told before the process goes.
      await modelCalls.settled(MODEL_CALLS_CLOSE_MS);
      modelCalls.stop();
      packages.stop();
      await lines?.close(LINES_CLOSE_MS);
    },
  };
}

/** What the packages route goes by and tells, all of it by the authorizer. */
async function packageSecurity(authorizer: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
}) {
  const advisories = await startAdvisorySource(authorizer);
  const tools = await startToolVersionSource(authorizer);
  const files = await startFetchedFileSource(authorizer);
  const holds = createPackageHoldReporter(authorizer);
  return {
    fetchedFiles: files.current,
    routes: {
      packageAdvisories: advisories.current,
      toolVersions: tools.current,
      defaultBranchVersions: createDefaultBranchReader(authorizer),
      packageAllowances: createPackageAllowanceReader(authorizer),
      reportPackageHold: holds,
      reportPackageInstall: createPackageInstallReporter(authorizer),
    },
    stop() {
      advisories.stop();
      tools.stop();
      files.stop();
      holds.stop();
    },
  };
}

/**
 * What the container's memory and the files the process may open, both read
 * once at start, size: the request body rooms (null without credential routes), how
 * many connections the forward proxy works on, and its queue room. The rooms
 * first: what they take of the memory is what the forward proxy's queues are
 * not given. It reads nothing itself, so the numbers can be tried.
 */
export function sizedFromMemory(
  memoryMib: number | null,
  openFiles: number | null,
  bodyRoomMib: Partial<Record<BodyRoom, number>> | null,
  logger: ProxyLogger,
): {
  rooms: Record<BodyRoom, number> | null;
  connections: ReturnType<typeof connectionsWithin>;
  queueRoomMib: number;
} {
  const solved =
    bodyRoomMib === null
      ? null
      : bodyRoomsAtStart(memoryMib, bodyRoomMib, logger);
  const rooms = solved?.rooms ?? null;
  const connectionMib =
    solved === null ? connectionMibFor(memoryMib, null) : solved.connectionMib;
  const queueRoomMib = queueRoomMibFor(memoryMib, rooms, connectionMib);
  logger.info("Forward proxy queue room set from container memory", {
    memoryMib,
    connectionMib,
    queueRoomMib,
    queueRssMib: queueRssMibOf(queueRoomMib),
  });
  const connections = connectionsWithin(
    openFiles,
    connectionRoomBytesFor(connectionMib),
  );
  return { rooms, connections, queueRoomMib };
}

/**
 * The two listeners' options, from the config and what main made for them.
 * Every connection that waits holds one of this process's descriptors,
 * whichever line it waits in: the forward proxy's two lines and the
 * credential routes count in one room.
 */
export function listenerOptions(
  config: EgressProxyConfig,
  parts: {
    logger: ProxyLogger;
    refusals?: RefusalJournal;
    connections: ReturnType<typeof connectionsWithin>;
    queueRoomMib: number;
    rooms: Record<BodyRoom, number> | null;
    forwardAllow?: ForwardAllow;
    who?: EgressWho;
    reportDenial?: (denial: EgressDenial) => void;
    packages?: Awaited<ReturnType<typeof packageSecurity>>["routes"];
    reportModelCall?: (grant: EgressGrant, call: ModelCall) => void;
    reportMcpServerRefusal?: (refusal: McpServerRefusal) => void;
    reportMcpToolList?: (list: McpToolList) => void;
    tellAgent?: TellAgent;
  },
): { forward: EgressProxyOptions; credential: CredentialProxyOptions | null } {
  const { logger, rooms } = parts;
  const waitRoom = createWaitRoom(parts.connections.count);
  const { tellAgent } = parts;
  const told = {
    ...(tellAgent === undefined ? {} : { tellAgent }),
    ...(parts.refusals === undefined ? {} : { refusals: parts.refusals }),
  };
  const forward: EgressProxyOptions = {
    ...told,
    ...(config.gateway === null ? {} : { gateway: config.gateway }),
    connectionsFrom: parts.connections.from,
    ...(parts.connections.roomBytes === null
      ? {}
      : { connectionRoomBytes: parts.connections.roomBytes }),
    hostname: config.hostname,
    logger,
    maxConnections: parts.connections.count,
    policy: { allow: [], allowPrivate: config.allowPrivate },
    port: config.port,
    queueRoomBytes: parts.queueRoomMib * MIB,
    waitRoom,
    ...(parts.reportDenial === undefined
      ? {}
      : { reportDenial: parts.reportDenial }),
    ...(parts.forwardAllow === undefined
      ? {}
      : { forwardAllow: parts.forwardAllow }),
    ...(parts.who === undefined ? {} : { who: parts.who }),
    ...(config.credential === null
      ? {}
      : {
          connectionRequests: createConnectionRequests({
            authorizerUrl: config.credential.authorizerUrl,
            token: config.credential.authorizerToken,
            logger,
          }),
        }),
  };
  const routes = config.credential;
  if (routes === null || rooms === null) return { forward, credential: null };
  const credential: CredentialProxyOptions = {
    bodyRooms: {
      stored: rooms.stored * MIB,
      called: rooms.called * MIB,
      other: rooms.other * MIB,
    },
    authorizer: { url: routes.authorizerUrl, token: routes.authorizerToken },
    hostname: config.hostname,
    logger,
    // Nothing: an upstream is reached only under the policy of the mark its
    // grant carries, the network of the setting that names it. A grant with
    // no mark the proxy keeps to is refused, wherever it points.
    policy: { allow: [], allowPrivate: [] },
    ...told,
    ...parts.packages,
    ...(parts.reportModelCall === undefined
      ? {}
      : { reportModelCall: parts.reportModelCall }),
    ...(parts.reportMcpServerRefusal === undefined
      ? {}
      : { reportMcpServerRefusal: parts.reportMcpServerRefusal }),
    ...(parts.reportMcpToolList === undefined
      ? {}
      : { reportMcpToolList: parts.reportMcpToolList }),
    ...(parts.reportDenial === undefined
      ? {}
      : { reportDenial: parts.reportDenial }),
    port: routes.port,
    waitRoom,
  };
  return { forward, credential };
}

/**
 * `--drain-seconds` shortens the wait where no other proxy takes the new calls
 * meanwhile.
 */
export function drainCapOf(args: string[]): number | undefined {
  const given = parseArgs({
    args,
    options: { "drain-seconds": { type: "string" } },
  }).values["drain-seconds"];
  if (given === undefined) return undefined;
  const seconds = Number(given);
  if (!(seconds >= 0)) {
    throw new Error("--drain-seconds takes a number of seconds");
  }
  return seconds * 1000;
}

if (import.meta.main) {
  logUncaught(proxyStderrLogger(process.env).error);
  const server = await main(process.env, {
    drainCapMs: drainCapOf(process.argv.slice(2)),
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    // Once each: the same signal again ends the process without the drain,
    // while the other of the two only drains along with the first.
    process.once(signal, () => {
      const exit = () => process.exit(0);
      Promise.resolve(server.stop()).then(exit, exit);
    });
  }
}
