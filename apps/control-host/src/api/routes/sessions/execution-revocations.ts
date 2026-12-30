import {
  adminRestoreSessionExecutionRequestSchema,
  adminRestoreSessionExecutionResponseSchema,
  adminRevokeSessionExecutionRequestSchema,
  adminRevokeSessionExecutionResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { ExecutionRevocationAdminService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

export function registerExecutionRevocationRoutes(
  router: ApiRouter,
  revocations: ExecutionRevocationAdminService,
) {
  apiRoute(router, "adminRevokeSessionExecution", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const body = await parseJsonBody(
      context,
      adminRevokeSessionExecutionRequestSchema,
    );
    const revoked = await mapped(() =>
      revocations.revoke(context.get("caller"), params.id, body.reason),
    );
    return jsonWithSchema(
      context,
      adminRevokeSessionExecutionResponseSchema,
      revoked,
    );
  });

  apiRoute(router, "adminRestoreSessionExecution", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const body = await parseJsonBody(
      context,
      adminRestoreSessionExecutionRequestSchema,
    );
    const restored = await mapped(() =>
      revocations.restore(context.get("caller"), params.id, body.reason),
    );
    return jsonWithSchema(
      context,
      adminRestoreSessionExecutionResponseSchema,
      restored,
    );
  });
}
