import { type PackageSecurityStore, receiptActorOf } from "@werft-ai/platform";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import {
  type PackageSecurityParts,
  readSessionsOfPackages,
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
  if (open.length === 0) return [];
  const sessionsOf = await readSessionsOfPackages(
    db,
    reader,
    sql`SELECT a.id::text AS key, v.session_id, v.installed_at AS at
      FROM ${packageAlerts} a JOIN ${sessionPackageVersions} v
        ON v.registry = a.registry AND v.name = a.name AND v.version = a.version
      WHERE a.id = ANY(${`{${open.map((alert) => alert.id).join(",")}}`}::uuid[])`,
    parts,
  );
  return open.map((alert) => ({ ...alert, ...sessionsOf(alert.id) }));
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
