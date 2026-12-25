import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/**
 * One save of the installation's settings or of an allowed address at a time.
 * Taken before the actor's and the workspace's rows, which every holder of it
 * goes on to lock.
 */
export async function lockInstallationConfig(tx: Database): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('installation_config'))`,
  );
}
