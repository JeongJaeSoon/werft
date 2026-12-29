import {
  effectivePermissionsSchema,
  memberUserParamsSchema,
  permissionExportQuerySchema,
  permissionExportSchema,
  permissionPolicySnapshotSchema,
  permissionPreviewRequestSchema,
  permissionPreviewSchema,
  replaceWorkspacePermissionsRequestSchema,
  workspacePermissionsSchema,
} from "@werft-ai/contracts";
import type { createPermissionService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  callerTakingCopy,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerPermissionRoutes(
  router: ApiRouter,
  service: ReturnType<typeof createPermissionService>,
) {
  apiRoute(router, "getWorkspacePermissions", async (context) => {
    const result = await service.get(context.get("caller"));
    return jsonWithSchema(context, workspacePermissionsSchema, result);
  });
  apiRoute(router, "previewWorkspacePermissions", async (context) => {
    const body = await parseJsonBody(context, permissionPreviewRequestSchema);
    const result = await service.preview(context.get("caller"), body);
    return jsonWithSchema(context, permissionPreviewSchema, result);
  });
  apiRoute(router, "replaceWorkspacePermissions", async (context) => {
    const body = await parseJsonBody(
      context,
      replaceWorkspacePermissionsRequestSchema,
    );
    const result = await service.replace(context.get("caller"), body);
    return jsonWithSchema(context, permissionPolicySnapshotSchema, result);
  });
  apiRoute(router, "exportWorkspacePermissions", async (context) => {
    const { format } = requireQuery(context, permissionExportQuerySchema);
    const result = await service.export(callerTakingCopy(context), format);
    return jsonWithSchema(context, permissionExportSchema, result);
  });
  apiRoute(router, "getEffectivePermissions", async (context) => {
    const { user_id } = requireParams(context, memberUserParamsSchema);
    const result = await service.effective(context.get("caller"), user_id);
    return jsonWithSchema(context, effectivePermissionsSchema, result);
  });
}
