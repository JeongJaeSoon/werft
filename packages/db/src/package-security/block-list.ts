import type {
  PackageBlockRow,
  PackageHoldReason,
  PackageSecurityStore,
  PackageVersion,
  SessionViewer,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  decodePackageCursor,
  encodePackageCursor,
  microsecondText,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { receipts, sessions } from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { allowanceInForce } from "./allowances.ts";
import {
  type PackageSecurityParts,
  readPackageSessions,
  shownTo,
} from "./package-sessions.ts";

type Row = {
  registry: string;
  name: string;
  version: string;
  reason: PackageHoldReason;
  advisory_id: string | null;
  available_at: Date | string | null;
  blocked_at: Date | string;
  allowance_id: string | null;
  allowed_by_user_id: string;
  allowed_at: Date | string;
  until: Date | string;
  at_text: string;
  key: string;
};

const sessionIdOf = sql`(r.target_ref->>'session_id')::uuid`;
const field = (name: string) => sql`(r.result->>${sql.raw(`'${name}'`)})`;
// How long the installation has a release wait; null for a malicious one.
const wait = sql`make_interval(days => ${field("min_release_age_days")}::int)`;
const refusedIn = (workspaceId: string) =>
  sql`r.owner_id = ${workspaceId} AND r.operation = 'fetch_package'`;

/**
 * The versions refused, one row each: when last, and what lets it in now. A
 * malicious one is counted from every session of the workspace, one that is
 * too new from those the viewer sees and only until it can be taken. One of
 * unknown age is old enough at the latest a whole wait after it was refused,
 * and stays while an owner lets it in.
 */
function blocked(
  db: Database,
  { workspaceId, viewer }: { workspaceId: string; viewer: SessionViewer },
  which: SQL = sql`true`,
) {
  return sql`
    SELECT b.*, a.id AS allowance_id, a.allowed_by_user_id, a.allowed_at,
      a.until, ${microsecondText(sql`b.blocked_at`)} AS at_text
    FROM (
      SELECT ${field("registry")} AS registry, ${field("package")} AS name,
        ${field("version")} AS version, ${field("reason_code")} AS reason,
        jsonb_build_array(${field("registry")}, ${field("package")},
          ${field("version")}, ${field("reason_code")})::text AS key,
        (array_agg(${field("advisory_id")} ORDER BY r.created_at DESC))[1]
          AS advisory_id,
        max(${field("available_at")}::timestamptz) AS available_at,
        max(r.created_at + ${wait}) AS waited_at,
        max(r.created_at) AS blocked_at
      FROM ${receipts} r
      WHERE ${refusedIn(workspaceId)} AND ${which} AND (
        ${field("reason_code")} = 'known_malware'
        OR (${field("reason_code")} = 'release_too_new'
          AND (${field("available_at")}::timestamptz > now()
            OR (${field("available_at")} IS NULL
              AND r.created_at + ${wait} > now() - interval '7 days'))
          AND EXISTS (SELECT 1 FROM ${sessions}
            WHERE ${sessions.id} = ${sessionIdOf} AND ${shownTo(db, viewer)})))
      GROUP BY 1, 2, 3, 4, 5
    ) b
    LEFT JOIN LATERAL (${allowanceInForce({
      workspaceId,
      registry: sql`b.registry`,
      name: sql`b.name`,
      version: sql`b.version`,
      reason: sql`b.reason`,
    })}) a ON true
    WHERE b.reason = 'known_malware' OR b.available_at IS NOT NULL
      OR b.waited_at > now() OR a.id IS NOT NULL`;
}

const viewOf = (row: Row): PackageBlockRow => ({
  registry: row.registry,
  name: row.name,
  version: row.version,
  reason: row.reason,
  advisoryId: row.advisory_id,
  availableAt: row.available_at === null ? null : new Date(row.available_at),
  blockedAt: new Date(row.blocked_at),
  allowance:
    row.allowance_id === null
      ? null
      : {
          id: row.allowance_id,
          allowedByUserId: row.allowed_by_user_id,
          allowedAt: new Date(row.allowed_at),
          until: new Date(row.until),
        },
});

const FILTERS = {
  known_malware: sql`b.reason = 'known_malware'`,
  release_too_new: sql`b.reason = 'release_too_new'`,
  allowed: sql`b.allowance_id IS NOT NULL`,
};

export async function listPackageBlocks(
  db: Database,
  query: Parameters<PackageSecurityStore["blocks"]>[0],
): ReturnType<PackageSecurityStore["blocks"]> {
  const list = `blocks:${query.filter ?? ""}`;
  const after =
    query.cursor === undefined
      ? undefined
      : decodePackageCursor(query.cursor, list);
  const rows = rowsOf<Row>(
    await withoutJit(db, (tx) =>
      tx.execute(sql`
        SELECT * FROM (${blocked(db, query)}) b
        WHERE ${query.filter === undefined ? sql`true` : FILTERS[query.filter]}
          ${after === undefined ? sql`` : sql`AND (b.blocked_at, b.key COLLATE "C") < (${after.at}::timestamptz, ${after.key}::text COLLATE "C")`}
        ORDER BY b.blocked_at DESC, b.key COLLATE "C" DESC
        LIMIT ${query.limit + 1}`),
    ).catch(rethrowCursorCastError),
  );
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(viewOf),
    nextCursor:
      rows.length > query.limit && last !== undefined
        ? encodePackageCursor({ list, at: last.at_text, key: last.key })
        : null,
  };
}

export async function readPackageBlock(
  db: Database,
  query: { workspaceId: string; viewer: SessionViewer } & PackageVersion & {
      reason: PackageHoldReason;
    },
  parts: PackageSecurityParts,
): ReturnType<PackageSecurityStore["block"]> {
  const which = sql`${field("registry")} = ${query.registry}
    AND ${field("package")} = ${query.name}
    AND ${field("version")} = ${query.version}
    AND ${field("reason_code")} = ${query.reason}`;
  const [row] = rowsOf<Row>(
    await withoutJit(db, (tx) => tx.execute(blocked(db, query, which))),
  );
  if (row === undefined) return null;
  return {
    ...viewOf(row),
    ...(await readPackageSessions(
      db,
      query,
      sql`SELECT ${sessionIdOf} AS session_id, r.created_at AS at
        FROM ${receipts} r WHERE ${refusedIn(query.workspaceId)} AND ${which}`,
      parts,
    )),
  };
}
