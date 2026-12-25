import {
  auditTargetNames,
  createPostgresAuditLogReader,
  type Database,
  keysOfNoOther,
} from "@werft-ai/db";
import {
  type AuditTargetNames,
  type AuthorizationPolicy,
  createAuditLogService,
  viewerFor,
  wouldAllow,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerAuditLogRoutes } from "./routes/access-control/audit-log.ts";

/** The targets' names as `viewerFor` lets the caller see them. */
export const auditTargetNamesOn =
  (db: Database, authorization: AuthorizationPolicy): AuditTargetNames =>
  async (caller, targets) => {
    const { viewer } = await viewerFor(authorization, caller);
    const names = await auditTargetNames(db, caller.ownerId, viewer, targets);
    const keyIds = targets.flatMap(({ kind, id }) =>
      kind === "api_key" && id !== null ? [id] : [],
    );
    // As GET /v1/members/{user_id}/api-keys: who manages members lists theirs.
    if (
      keyIds.length === 0 ||
      (await wouldAllow(authorization, caller, "member.manage", {
        kind: "workspace",
        id: caller.ownerId,
      }))
    ) {
      return names;
    }
    const told = await keysOfNoOther(db, viewer.userId, keyIds);
    return names.map((name, at) =>
      targets[at]?.kind === "api_key" && !told.has(targets[at].id ?? "")
        ? { name: null, hidden: true }
        : name,
    );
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
