import type { ApiRouter } from "../../app.ts";
import { installationStatusApi } from "../../definitions/limits/installation-status.ts";
import type { InstallationStatusReader } from "../../installation/installation-status.ts";
import { serve } from "../../serve.ts";

/** The console's note for an installation without a disk quota. */
export function registerInstallationStatusRoutes(
  router: ApiRouter,
  reader: InstallationStatusReader,
) {
  serve(router, installationStatusApi, {
    getInstallationStatus: ({ caller }) => reader.read(caller),
  });
}
