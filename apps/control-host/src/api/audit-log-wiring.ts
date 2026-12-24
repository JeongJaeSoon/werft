import { createPostgresAuditLogReader, type Database } from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createAuditLogService,
  viewerFor,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerAuditLogRoutes } from "./routes/access-control/audit-log.ts";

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
      viewerFor,
    }),
  );
}
