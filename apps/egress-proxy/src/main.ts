import { startAddressReports } from "./address-report.ts";
import { createWaitRoom } from "./admission.ts";
import { egressProxyConfigFromEnv } from "./config.ts";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
  startCredentialProxy,
} from "./credential.ts";
import { createDenialReporter } from "./denial-report.ts";
import { createForwardAllow } from "./forward-allow.ts";
import { createProxyLogger } from "./logger.ts";
import { connectionsFor, openFileLimitAtStart } from "./open-files.ts";
import { createPackageHoldReporter } from "./package-hold-report.ts";
import { startEgressProxy, systemResolver } from "./proxy.ts";
import {
  bodyRoomsAtStart,
  containerMemoryMib,
  queueRoomMibFor,
} from "./request-bodies.ts";
import { sourceDigest } from "./source.ts";

const MIB = 1024 * 1024;

/**
 * The only container on the worker network with a route off it. Workers
 * reach it through `HTTP_PROXY`/`HTTPS_PROXY`; everything it will not
 * forward is unreachable from a worker, because nothing else is. The
 * credential routes, when configured, are where a worker's provider and
 * repository calls pick up the credentials it never holds.
 */
export async function main(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly port: number; stop(): void | Promise<void> }> {
  const config = egressProxyConfigFromEnv(environment);
  const logger = createProxyLogger(config.logLevel);
  const policy = { allow: config.allow, allowPrivate: config.allowPrivate };
  if (config.gateway === null) {
    logger.warn(
      "No worker gateway named (WORKER_GATEWAY_URL unset, or https); workers' calls to the control API stand in line with all other work",
      {},
    );
  }
  // The rooms first: what they take of the container's memory is what the
  // forward proxy's queues are not given.
  const memoryMib = containerMemoryMib();
  const rooms =
    config.credential === null
      ? null
      : bodyRoomsAtStart(memoryMib, config.bodyRoomMib, logger);
  const queueRoomMib = queueRoomMibFor(memoryMib, rooms);
  logger.info("Forward proxy queue room set from container memory", {
    memoryMib,
    queueRoomMib,
  });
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
  // Every connection that waits holds one of this process's descriptors,
  // whichever line it waits in: the forward proxy's two lines and the
  // credential routes count in one room.
  const waitRoom = createWaitRoom(connectionsFor(openFileLimitAtStart()));
  const forward = await startEgressProxy({
    ...(config.gateway === null ? {} : { gateway: config.gateway }),
    hostname: config.hostname,
    logger,
    policy,
    port: config.port,
    queueRoomBytes: queueRoomMib * MIB,
    waitRoom,
    // Through the authorizer the credential routes ask: without one, a
    // refusal is answered and reported to nobody.
    ...(config.credential === null
      ? {}
      : {
          reportDenial: createDenialReporter({
            authorizerUrl: config.credential.authorizerUrl,
            token: config.credential.authorizerToken,
            logger,
          }),
        }),
    ...(forwardAllow === null ? {} : { forwardAllow }),
    sourceDigest: sourceDigest(import.meta.dir),
  });
  if (config.credential === null || rooms === null) {
    logger.warn(
      "Credential routes are off (EGRESS_AUTHORIZER_URL unset); workers cannot reach their provider or repository",
      {},
    );
    return forward;
  }
  const holds = createPackageHoldReporter({
    authorizerUrl: config.credential.authorizerUrl,
    token: config.credential.authorizerToken,
    logger,
  });
  const credential = startCredentialProxy({
    bodyRooms: {
      stored: rooms.stored * MIB,
      called: rooms.called * MIB,
      other: rooms.other * MIB,
    },
    authorizer: {
      url: config.credential.authorizerUrl,
      token: config.credential.authorizerToken,
    },
    hostname: config.hostname,
    logger,
    // The forward allowlists plus what only these routes may reach. The
    // upstream is always the authorizer's to name, never the worker's.
    policy: {
      allow: [...config.allow, ...config.credential.allow],
      allowPrivate: [...config.allowPrivate, ...config.credential.allowPrivate],
    },
    // Public only: a registry's redirect is never a way into the private plane.
    packagesRedirect: {
      allow: config.credential.packagesRedirect,
      allowPrivate: [],
    },
    reportPackageHold: holds,
    port: config.credential.port,
    waitRoom,
  });
  // Every address of this proxy, for the API to hold off a private
  // upstream: on a network the API shares, its name answers with one alone.
  const reports = startAddressReports({
    authorizerUrl: config.credential.authorizerUrl,
    token: config.credential.authorizerToken,
    logger,
  });
  return {
    port: forward.port,
    // The word that this proxy stopped goes out while it still answers:
    // said after the listeners closed, a proxy killed in between would
    // leave a row that stands for whatever takes its address.
    async stop(): Promise<void> {
      await reports.stop();
      credential.stop();
      forward.stop();
      forwardAllow?.stop();
      holds.stop();
    },
  };
}

if (import.meta.main) {
  const server = await main();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void Promise.resolve(server.stop()).finally(() => process.exit(0));
    });
  }
}
