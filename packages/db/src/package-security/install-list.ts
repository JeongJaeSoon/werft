import type {
  PackageInstallRow,
  PackageSecurityStore,
  SessionViewer,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { containsPattern } from "../control-shared.ts";
import {
  decodePackageCursor,
  encodePackageCursor,
  microsecondText,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import {
  type PackageSecurityParts,
  readPackageSessions,
  shownTo,
} from "./package-sessions.ts";
import { packageAlerts, sessionPackageVersions } from "./schema.ts";

type Row = {
  registry: string;
  name: string;
  version: string;
  installed_at: Date | string;
  sessions: number;
  advisory_id: string | null;
  at_text: string;
  key: string;
};

const viewOf = (row: Row): PackageInstallRow => ({
  registry: row.registry,
  name: row.name,
  version: row.version,
  installedAt: new Date(row.installed_at),
  sessionCount: row.sessions,
  advisoryId: row.advisory_id,
});

/**
 * The versions taken, one row each, by the sessions the viewer sees alone.
 * `OFFSET 0` keeps the packages of a session looked up by its id: as a join
 * they may be read from the first row on for each session.
 */
const installed = (
  db: Database,
  { workspaceId, viewer }: { workspaceId: string; viewer: SessionViewer },
  which: SQL,
) => sql`
  WITH shown AS MATERIALIZED (
    SELECT ${sessions.id} FROM ${sessions}
    WHERE ${sessions.ownerId} = ${workspaceId}
      AND EXISTS (SELECT 1 FROM ${sessionPackageVersions} v
        WHERE v.session_id = ${sessions.id} AND ${which} OFFSET 0)
      AND ${shownTo(db, viewer)}
  )
  SELECT i.*, a.advisory_id, ${microsecondText(sql`i.installed_at`)} AS at_text
  FROM (
    SELECT v.registry, v.name, v.version, max(v.installed_at) AS installed_at,
      count(*)::int AS sessions,
      jsonb_build_array(v.registry, v.name, v.version)::text AS key
    FROM ${sessionPackageVersions} v JOIN shown ON shown.id = v.session_id
    WHERE ${which}
    GROUP BY v.registry, v.name, v.version
  ) i
  LEFT JOIN ${packageAlerts} a ON a.workspace_id = ${workspaceId}
    AND a.registry = i.registry AND a.name = i.name AND a.version = i.version`;

export async function listPackageInstalls(
  db: Database,
  query: Parameters<PackageSecurityStore["installs"]>[0],
): ReturnType<PackageSecurityStore["installs"]> {
  const list = "installs";
  const after =
    query.cursor === undefined
      ? undefined
      : decodePackageCursor(query.cursor, list);
  const named =
    query.name === undefined
      ? sql`true`
      : sql`v.name ILIKE ${containsPattern(query.name)}`;
  const rows = rowsOf<Row>(
    await withoutJit(db, (tx) =>
      tx.execute(sql`
        ${installed(db, query, named)}
        ${after === undefined ? sql`` : sql`WHERE (i.installed_at, i.key COLLATE "C") < (${after.at}::timestamptz, ${after.key}::text COLLATE "C")`}
        ORDER BY i.installed_at DESC, i.key COLLATE "C" DESC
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

export async function readPackageInstall(
  db: Database,
  query: Parameters<PackageSecurityStore["install"]>[0],
  parts: PackageSecurityParts,
): ReturnType<PackageSecurityStore["install"]> {
  const which = sql`v.registry = ${query.registry} AND v.name = ${query.name}
    AND v.version = ${query.version}`;
  const [row] = rowsOf<Row>(
    await withoutJit(db, (tx) => tx.execute(installed(db, query, which))),
  );
  if (row === undefined) return null;
  return {
    ...viewOf(row),
    ...(await readPackageSessions(
      db,
      query,
      sql`SELECT v.session_id, v.installed_at AS at
        FROM ${sessionPackageVersions} v WHERE ${which}`,
      parts,
    )),
  };
}
