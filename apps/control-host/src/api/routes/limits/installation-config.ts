import type { ApiRouter } from "../../app.ts";
import { installationConfigApi } from "../../definitions/limits/installation-config.ts";
import type { InstallationConfigAdmin } from "../../installation-config.ts";
import { serve } from "../../serve.ts";

export function registerInstallationConfigRoutes(
  router: ApiRouter,
  admin: InstallationConfigAdmin,
) {
  serve(router, installationConfigApi, {
    getInstallationConfig: ({ caller }) => admin.read(caller),
    updateInstallationConfig: ({ caller, body }) => admin.change(caller, body),
  });
}
