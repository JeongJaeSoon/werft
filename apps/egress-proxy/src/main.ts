import { startAddressReports } from "./address-report.ts";
import { egressProxyConfigFromEnv } from "./config.ts";
import { startCredentialProxy } from "./credential.ts";
import { createDenialReporter } from "./denial-report.ts";
import { createProxyLogger } from "./logger.ts";
import { createPackageHoldReporter } from "./package-hold-report.ts";
import { startEgressProxy } from "./proxy.ts";
import { bodyRoomsFor, containerMemoryMib } from "./request-bodies.ts";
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
  const forward = await startEgressProxy({
    hostname: config.hostname,
    logger,
    policy,
    port: config.port,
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
    sourceDigest: sourceDigest(import.meta.dir),
  });
  if (config.credential === null) {
    logger.warn(
      "Credential routes are off (EGRESS_AUTHORIZER_URL unset); workers cannot reach their provider or repository",
      {},
    );
    return forward;
  }
  const memoryMib = containerMemoryMib();
  const { rooms, fits } = bodyRoomsFor(memoryMib, config.bodyRoomMib);
  const roomFields = {
    memoryMib,
    objectStoreMib: rooms.stored,
    modelMib: rooms.called,
    otherMib: rooms.other,
  };
  logger.info("Request body rooms set from container memory", roomFields);
  if (!fits) {
    logger.warn(
      "Request body rooms take more than the container memory leaves for them; bodies piling up may run the proxy out of memory",
      roomFields,
    );
  }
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
    reportPackageHold: createPackageHoldReporter({
      authorizerUrl: config.credential.authorizerUrl,
      token: config.credential.authorizerToken,
      logger,
    }),
    port: config.credential.port,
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
