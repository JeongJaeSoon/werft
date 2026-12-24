import {
  auditTargetNames,
  createPostgresAuditLogReader,
  type Database,
} from "@werft-ai/db";
import {
  type AuditTargetNames,
  type AuthorizationPolicy,
  createAuditLogService,
  viewerFor,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerAuditLogRoutes } from "./routes/access-control/audit-log.ts";

/** The targets' names as `viewerFor` lets the caller see them. */
export const auditTargetNamesOn =
  (db: Database, authorization: AuthorizationPolicy): AuditTargetNames =>
  async (caller, targets) => {
    const { viewer } = await viewerFor(authorization, caller);
    return auditTargetNames(db, caller.ownerId, viewer, targets);
  };

/** The audit log's routes over Postgres, naming only what the reader may see. */
export function registerAuditLogRoutesOn(
  db: Database,
  router: ApiRouter,
  authorization: AuthorizationPolicy,
): void {
  registerAuditLogRoutes(
    router,
    createAuditLogService({
      authorization,
      reader: createPostgresAuditLogReader(db),
      targetNames: auditTargetNamesOn(db, authorization),
    }),
  );
}
