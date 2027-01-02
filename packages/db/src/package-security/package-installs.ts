import type { PackageInstall } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionOfPackagesToken } from "./packages-token.ts";
import { packageVersions, sessionPackageVersions } from "./schema.ts";

/** A statement takes some 32,000 parameters. */
const ROWS_AT_ONCE = 2_000;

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
  await recordSessionPackages(
    db,
    session.sessionId,
    report.packages.map(({ package: name, ...taken }) => ({ ...taken, name })),
  );
  return { outcome: "recorded", sessionId: session.sessionId };
}

export async function recordSessionPackages(
  db: Database,
  sessionId: string,
  packages: readonly (Omit<PackageInstall, "package"> & { name: string })[],
): Promise<void> {
  // In one order for every report, so two of them never wait on each other;
  // and one row a version, as a statement may not touch a row twice.
  const installs = [
    ...new Map(
      packages.map((taken) => [
        JSON.stringify([taken.registry, taken.name, taken.version]),
        taken,
      ]),
    ),
  ]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, taken]) => ({
      registry: taken.registry,
      name: taken.name,
      version: taken.version,
      early: taken.early,
    }));
  const { registry, name, version, lastInstalledAt } = packageVersions;
  await db.transaction(async (tx) => {
    for (let at = 0; at < installs.length; at += ROWS_AT_ONCE) {
      const some = installs.slice(at, at + ROWS_AT_ONCE);
      await tx
        .insert(packageVersions)
        .values(some.map(({ early, ...taken }) => taken))
        .onConflictDoUpdate({
          target: [registry, name, version],
          set: { lastInstalledAt: sql`now()` },
          setWhere: sql`${lastInstalledAt} < now() - interval '1 hour'`,
        });
      await tx
        .insert(sessionPackageVersions)
        .values(some.map((taken) => ({ sessionId, ...taken })))
        .onConflictDoNothing();
    }
  });
}
