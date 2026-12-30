import {
  allowPackageRequestSchema,
  listPackageAlertsResponseSchema,
  listPackageBlocksQuerySchema,
  listPackageBlocksResponseSchema,
  listPackageInstallsQuerySchema,
  listPackageInstallsResponseSchema,
  listRepositoryUpdatesQuerySchema,
  listRepositoryUpdatesResponseSchema,
  packageAlertParamsSchema,
  packageAllowanceParamsSchema,
  packageAllowanceSchema,
  packageBlockQuerySchema,
  packageBlockResponseSchema,
  packageInstallQuerySchema,
  packageInstallResponseSchema,
  repositoryUpdateQuerySchema,
  repositoryUpdateResponseSchema,
  startRepositoryUpdateRequestSchema,
  startRepositoryUpdateResponseSchema,
} from "@werft-ai/contracts/package-security";
import type { PackageSecurityService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  mapped,
  requireIdempotencyKey,
  requireParams,
  requireQuery,
} from "../errors.ts";

export function registerPackageSecurityRoutes(
  router: ApiRouter,
  service: PackageSecurityService,
) {
  apiRoute(router, "listRepositoryUpdates", async (context) => {
    const query = requireQuery(context, listRepositoryUpdatesQuerySchema);
    const page = await mapped(() =>
      service.updates(context.get("caller"), query),
    );
    return jsonWithSchema(context, listRepositoryUpdatesResponseSchema, page);
  });

  apiRoute(router, "getRepositoryUpdate", async (context) => {
    const { repository_id } = requireQuery(
      context,
      repositoryUpdateQuerySchema,
    );
    const update = await mapped(() =>
      service.update(context.get("caller"), repository_id),
    );
    return jsonWithSchema(context, repositoryUpdateResponseSchema, update);
  });

  apiRoute(router, "startRepositoryUpdate", async (context) => {
    const key = requireIdempotencyKey(context);
    const body = await parseJsonBody(
      context,
      startRepositoryUpdateRequestSchema,
    );
    const started = await mapped(() =>
      service.startUpdate(context.get("caller"), key, body),
    );
    return jsonWithSchema(
      context,
      startRepositoryUpdateResponseSchema,
      started,
    );
  });

  apiRoute(router, "listPackageAlerts", async (context) => {
    const alerts = await mapped(() => service.alerts(context.get("caller")));
    return jsonWithSchema(context, listPackageAlertsResponseSchema, alerts);
  });

  apiRoute(router, "resolvePackageAlert", async (context) => {
    const { id } = requireParams(context, packageAlertParamsSchema);
    await mapped(() => service.resolveAlert(context.get("caller"), id));
    return context.body(null, 204);
  });

  apiRoute(router, "listPackageBlocks", async (context) => {
    const query = requireQuery(context, listPackageBlocksQuerySchema);
    const page = await mapped(() =>
      service.blocks(context.get("caller"), query),
    );
    return jsonWithSchema(context, listPackageBlocksResponseSchema, page);
  });

  apiRoute(router, "getPackageBlock", async (context) => {
    const query = requireQuery(context, packageBlockQuerySchema);
    const block = await mapped(() =>
      service.block(context.get("caller"), query),
    );
    return jsonWithSchema(context, packageBlockResponseSchema, block);
  });

  apiRoute(router, "listPackageInstalls", async (context) => {
    const query = requireQuery(context, listPackageInstallsQuerySchema);
    const page = await mapped(() =>
      service.installs(context.get("caller"), query),
    );
    return jsonWithSchema(context, listPackageInstallsResponseSchema, page);
  });

  apiRoute(router, "getPackageInstall", async (context) => {
    const query = requireQuery(context, packageInstallQuerySchema);
    const install = await mapped(() =>
      service.install(context.get("caller"), query),
    );
    return jsonWithSchema(context, packageInstallResponseSchema, install);
  });

  apiRoute(router, "allowPackage", async (context) => {
    const body = await parseJsonBody(context, allowPackageRequestSchema);
    const allowed = await mapped(() =>
      service.allow(context.get("caller"), body),
    );
    return jsonWithSchema(context, packageAllowanceSchema, allowed);
  });

  apiRoute(router, "endPackageAllowance", async (context) => {
    const { id } = requireParams(context, packageAllowanceParamsSchema);
    await mapped(() => service.endAllowance(context.get("caller"), id));
    return context.body(null, 204);
  });
}
