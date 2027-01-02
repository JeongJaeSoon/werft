import { and, gt, inArray, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { workerCredentials } from "../schema.ts";

/**
 * How long a worker's token is kept past its end. An ended one is refused as
 * one never issued is, so only what comes late is read by it: what the proxy
 * counted for it, the packages it fetched, a last batch of telemetry, and
 * whether its worker held it as its turn was cut. Each comes within minutes.
 */
const KEPT_DAYS = 7;

const BATCH = 5_000;

/** Deletes the worker tokens that expired or were revoked KEPT_DAYS ago. */
export async function purgeEndedWorkerCredentials(
  db: Database,
): Promise<number> {
  const { tokenHash, revokedAt, expiresAt } = workerCredentials;
  // By key, so no batch goes over what the ones before it left.
  let after: Uint8Array | null = null;
  for (let deleted = 0; ; ) {
    const ended: { tokenHash: Uint8Array }[] = await db
      .select({ tokenHash })
      .from(workerCredentials)
      .where(
        and(
          sql`least(${revokedAt}, ${expiresAt}) <= ${DB_NOW} - make_interval(days => ${KEPT_DAYS})`,
          after === null ? undefined : gt(tokenHash, after),
        ),
      )
      .orderBy(tokenHash)
      .limit(BATCH);
    after = ended.at(-1)?.tokenHash ?? null;
    if (after === null) return deleted;
    await db.delete(workerCredentials).where(
      inArray(
        tokenHash,
        ended.map((row) => row.tokenHash),
      ),
    );
    deleted += ended.length;
  }
}
