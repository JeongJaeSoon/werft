import type { PackageInstall } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionOfPackagesToken } from "./packages-token.ts";
import { packageVersions, sessionPackageVersions } from "./schema.ts";

/**
 * Keeps the versions a session took: each once for good, and once for the
 * session. The token may have ended by now, as the report follows the
 * download.
 */
export async function recordPackageInstalls(
  db: Database,
  report: { tokenHash: Uint8Array; packages: readonly PackageInstall[] },
): Promise<
  { outcome: "recorded"; sessionId: string } | { outcome: "invalid_token" }
> {
  const session = await sessionOfPackagesToken(db, report.tokenHash, {
    ended: "taken",
  });
  if (session === null) return { outcome: "invalid_token" };
  const recorded = {
    outcome: "recorded",
    sessionId: session.sessionId,
  } as const;
  // In one order for every report, so two of them never wait on each other;
  // and one row a version, as a statement may not touch a row twice.
  const installs = [
    ...new Map(
      report.packages.map((taken) => [
        JSON.stringify([taken.registry, taken.package, taken.version]),
        taken,
      ]),
    ),
  ]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, taken]) => ({
      registry: taken.registry,
      name: taken.package,
      version: taken.version,
      early: taken.early,
    }));
  if (installs.length === 0) return recorded;
  const { registry, name, version, lastInstalledAt } = packageVersions;
  await db.transaction(async (tx) => {
    await tx
      .insert(packageVersions)
      .values(installs.map(({ early, ...taken }) => taken))
      .onConflictDoUpdate({
        target: [registry, name, version],
        set: { lastInstalledAt: sql`now()` },
        setWhere: sql`${lastInstalledAt} < now() - interval '1 hour'`,
      });
    await tx
      .insert(sessionPackageVersions)
      .values(
        installs.map((taken) => ({ sessionId: session.sessionId, ...taken })),
      )
      .onConflictDoNothing();
  });
  return recorded;
}
