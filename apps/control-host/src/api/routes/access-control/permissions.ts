import type { createPermissionService } from "@werft-ai/platform";
import { type ApiRouter, callerTakingCopy } from "../../app.ts";
import { permissionsApi } from "../../definitions/access-control/permissions.ts";
import { serve } from "../../serve.ts";

export function registerPermissionRoutes(
  router: ApiRouter,
  service: ReturnType<typeof createPermissionService>,
) {
  serve(router, permissionsApi, {
    getWorkspacePermissions: ({ caller }) => service.get(caller),
    previewWorkspacePermissions: ({ caller, body }) =>
      service.preview(caller, body),
    replaceWorkspacePermissions: ({ caller, body }) =>
      service.replace(caller, body),
    exportWorkspacePermissions: ({ context, query }) =>
      service.export(callerTakingCopy(context), query.format),
    getEffectivePermissions: ({ caller, params }) =>
      service.effective(caller, params.user_id),
  });
}
