import {
  type PackageAllowance,
  type PackageAllowanceRow,
  type PackageSecurityStore,
  receiptActorOf,
} from "@werft-ai/platform";
import { and, eq, gt, isNull, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionOfPackagesToken } from "./packages-token.ts";
import { packageAllowances } from "./schema.ts";

const inForce = sql`pa.ended_at IS NULL AND pa.until > now()`;

/** The allowance that lets a refused version in now, the longest of several. */
export const allowanceInForce = (of: {
  workspaceId: string;
  registry: SQL;
  name: SQL;
  version: SQL;
  reason: SQL;
}): SQL => sql`
  SELECT pa.id, pa.allowed_by_user_id, pa.allowed_at, pa.until
  FROM ${packageAllowances} pa
  WHERE pa.workspace_id = ${of.workspaceId}::uuid
    AND pa.registry = ${of.registry} AND pa.name = ${of.name}
    AND pa.version = ${of.version} AND pa.reason = ${of.reason}
    AND ${inForce}
  ORDER BY pa.until DESC, pa.id LIMIT 1`;

/**
 * The versions let in now in the workspace of the session a packages token was
 * given to, read as a download is asked for: one taken back lets nothing more
 * in. None for a token that ended or is none.
 */
export async function allowancesOfPackagesToken(
  db: Database,
  tokenHash: Uint8Array,
): Promise<PackageAllowance[]> {
  const session = await sessionOfPackagesToken(db, tokenHash, {
    ended: "refused",
  });
  return session === null ? [] : allowancesOfWorkspace(db, session.ownerId);
}

export async function allowancesOfWorkspace(
  db: Database,
  ownerId: string,
): Promise<PackageAllowance[]> {
  const { registry, name, version, reason, workspaceId, endedAt, until } =
    packageAllowances;
  return db
    .selectDistinct({ registry, package: name, version, reason })
    .from(packageAllowances)
    .where(
      and(
        eq(sql`${workspaceId}::text`, ownerId),
        isNull(endedAt),
        gt(until, DB_NOW),
      ),
    );
}

const targetOf = (workspaceId: string) => ({
  resource: { kind: "workspace" as const, id: workspaceId },
  workspace_id: workspaceId,
});

export async function allowPackage(
  db: Database,
  input: Parameters<PackageSecurityStore["allow"]>[0],
): Promise<PackageAllowanceRow> {
  const { workspaceId, version: of, reason, until, userId } = input;
  return db.transaction(async (tx) => {
    const [standing] = rowsOf<{
      id: string;
      allowed_by_user_id: string;
      allowed_at: Date | string;
      until: Date | string;
    }>(
      await tx.execute(
        allowanceInForce({
          workspaceId,
          registry: sql`${of.registry}`,
          name: sql`${of.name}`,
          version: sql`${of.version}`,
          reason: sql`${reason}`,
        }),
      ),
    );
    if (standing !== undefined) {
      return {
        id: standing.id,
        allowedByUserId: standing.allowed_by_user_id,
        allowedAt: new Date(standing.allowed_at),
        until: new Date(standing.until),
      };
    }
    const [made] = await tx
      .insert(packageAllowances)
      .values({
        id: crypto.randomUUID(),
        workspaceId,
        ...of,
        reason,
        allowedByUserId: userId,
        until,
      })
      .returning({
        id: packageAllowances.id,
        allowedByUserId: packageAllowances.allowedByUserId,
        allowedAt: packageAllowances.allowedAt,
        until: packageAllowances.until,
      });
    if (made === undefined) throw new Error("the allowance was not kept");
    await insertPrincipalReceipt(tx, input.principal, {
      id: input.receiptId,
      ownerId: workspaceId,
      actor: receiptActorOf(input.principal),
      operation: "allow_package",
      targetRef: targetOf(workspaceId),
      status: "succeeded",
      result: {
        registry: of.registry,
        package: of.name,
        version: of.version,
        reason_code: reason,
        until: until.toISOString(),
      },
    });
    return made;
  });
}

/**
 * Ends every allowance of the version for that reason, not the one named
 * alone: two owners may each have let it in at once.
 */
export async function endPackageAllowance(
  db: Database,
  input: Parameters<PackageSecurityStore["endAllowance"]>[0],
): Promise<boolean> {
  const { workspaceId, allowanceId } = input;
  return db.transaction(async (tx) => {
    const [ended] = rowsOf<{
      registry: string;
      name: string;
      version: string;
      reason: string;
    }>(
      await tx.execute(sql`
        UPDATE ${packageAllowances} pa SET ended_at = now()
        FROM ${packageAllowances} named
        WHERE named.id = ${allowanceId}::uuid
          AND named.workspace_id = ${workspaceId}::uuid
          AND pa.workspace_id = named.workspace_id
          AND pa.registry = named.registry AND pa.name = named.name
          AND pa.version = named.version AND pa.reason = named.reason
          AND ${inForce}
        RETURNING pa.registry, pa.name, pa.version, pa.reason`),
    );
    if (ended === undefined) return false;
    await insertPrincipalReceipt(tx, input.principal, {
      id: input.receiptId,
      ownerId: workspaceId,
      actor: receiptActorOf(input.principal),
      operation: "end_package_allowance",
      targetRef: targetOf(workspaceId),
      status: "succeeded",
      result: {
        registry: ended.registry,
        package: ended.name,
        version: ended.version,
        reason_code: ended.reason,
      },
    });
    return true;
  });
}
