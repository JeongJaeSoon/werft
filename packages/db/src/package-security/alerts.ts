import { type PackageSecurityStore, receiptActorOf } from "@werft-ai/platform";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import {
  type PackageSecurityParts,
  readPackageSessions,
} from "./package-sessions.ts";
import { packageAlerts, sessionPackageVersions } from "./schema.ts";

/** The alerts nobody resolved, each with the sessions that took the version. */
export async function readPackageAlerts(
  db: Database,
  reader: Parameters<PackageSecurityStore["alerts"]>[0],
  parts: PackageSecurityParts,
): ReturnType<PackageSecurityStore["alerts"]> {
  const { id, registry, name, version, advisoryId, installedAt, foundAt } =
    packageAlerts;
  const open = await db
    .select({ id, registry, name, version, advisoryId, installedAt, foundAt })
    .from(packageAlerts)
    .where(
      and(
        eq(packageAlerts.workspaceId, reader.workspaceId),
        isNull(packageAlerts.resolvedAt),
      ),
    )
    .orderBy(desc(foundAt), id);
  return Promise.all(
    open.map(async (alert) => ({
      ...alert,
      ...(await readPackageSessions(
        db,
        reader,
        sql`SELECT v.session_id, v.installed_at AS at
          FROM ${sessionPackageVersions} v
          WHERE v.registry = ${alert.registry} AND v.name = ${alert.name}
            AND v.version = ${alert.version}`,
        parts,
      )),
    })),
  );
}

export function resolvePackageAlert(
  db: Database,
  input: Parameters<PackageSecurityStore["resolveAlert"]>[0],
): Promise<boolean> {
  const { workspaceId, alertId } = input;
  return db.transaction(async (tx) => {
    const [resolved] = await tx
      .update(packageAlerts)
      .set({ resolvedAt: DB_NOW, resolvedByUserId: input.userId })
      .where(
        and(
          eq(packageAlerts.id, alertId),
          eq(packageAlerts.workspaceId, workspaceId),
          isNull(packageAlerts.resolvedAt),
        ),
      )
      .returning();
    if (resolved === undefined) return false;
    await insertPrincipalReceipt(tx, input.principal, {
      id: input.receiptId,
      ownerId: workspaceId,
      actor: receiptActorOf(input.principal),
      operation: "resolve_package_alert",
      targetRef: {
        resource: { kind: "workspace", id: workspaceId },
        workspace_id: workspaceId,
      },
      status: "succeeded",
      result: {
        registry: resolved.registry,
        package: resolved.name,
        version: resolved.version,
        advisory_id: resolved.advisoryId,
      },
    });
    return true;
  });
}
