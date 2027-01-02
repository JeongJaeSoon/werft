import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workerLaunches } from "../schema.ts";

/**
 * The credential hash a launch stores, for a caller that knows the launch's
 * current fingerprint (`launchNonceFingerprint`); null once the credential
 * was taken back or issued anew. Whether it may still be claimed is judged
 * by the claim, under the launch's lock.
 */
export async function launchNonceHashOf(
  db: Database,
  launch: { executionId: string; fingerprint: string },
): Promise<Uint8Array | null> {
  const [row] = await db
    .select({ nonceHash: workerLaunches.nonceHash })
    .from(workerLaunches)
    .where(
      and(
        eq(workerLaunches.executionId, launch.executionId),
        sql`encode(sha256(${workerLaunches.nonceHash}), 'hex') = ${launch.fingerprint}`,
      ),
    );
  return row?.nonceHash ?? null;
}
