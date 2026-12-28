import {
  createPostgresEgressAccessRead,
  createPostgresEgressLogRead,
  createPostgresImagePackages,
  createPostgresLaunchRecordRead,
} from "@werft-ai/db";
import {
  createEgressAccessReadService,
  createEgressLogReadService,
  createImagePackagesReadService,
  createLaunchRecordReadService,
  PUBLIC_PACKAGE_HOSTS,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { egressCredentialRoutesOf } from "./egress/egress-credential-route.ts";
import { egressDenialRoutes } from "./egress/egress-denial-routes.ts";
import { registerEgressAccessRoutes } from "./routes/sessions/egress-accesses.ts";
import { registerEgressLogRoutes } from "./routes/sessions/egress-log.ts";
import { registerLaunchRecordRoutes } from "./routes/sessions/launch-records.ts";
import { registerImagePackageRoutes } from "./routes/workers/image-packages.ts";

/** The console's reads of what the egress proxy and workers reported. */
export function workerReportRoutes(
  deps: Parameters<typeof egressDenialRoutes>[0] & {
    /** Where the object store route sends; null with checkpoints off. */
    objectStoreUrl: string | null;
  },
): (router: ApiRouter) => void {
  const denials = egressDenialRoutes(deps);
  const accesses = createEgressAccessReadService({
    authorization: deps.authorization,
    store: createPostgresEgressAccessRead(deps.db),
  });
  const log = createEgressLogReadService({
    authorization: deps.authorization,
    store: createPostgresEgressLogRead(deps.db),
    routes: {
      ...egressCredentialRoutesOf(deps.db, deps.objectStoreUrl),
      packageHosts: PUBLIC_PACKAGE_HOSTS,
    },
  });
  const imagePackages = createImagePackagesReadService({
    authorization: deps.authorization,
    store: createPostgresImagePackages(deps.db),
  });
  const launchRecords = createLaunchRecordReadService({
    authorization: deps.authorization,
    store: createPostgresLaunchRecordRead(deps.db),
  });
  return (router) => {
    denials(router);
    registerEgressAccessRoutes(router, accesses);
    registerEgressLogRoutes(router, log);
    registerLaunchRecordRoutes(router, launchRecords);
    registerImagePackageRoutes(router, imagePackages);
  };
}
