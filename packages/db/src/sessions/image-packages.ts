import { imagePackagesDigestSchema } from "@werft-ai/contracts";
import type { ImagePackagesStore } from "@werft-ai/platform";
import { desc, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, workerImagePackages } from "../schema.ts";
import { acquireFence } from "./fence.ts";

export function createPostgresImagePackages(db: Database): ImagePackagesStore {
  return {
    async holds(digest) {
      const [row] = await db
        .select({ digest: workerImagePackages.digest })
        .from(workerImagePackages)
        .where(eq(workerImagePackages.digest, digest))
        .limit(1);
      return row !== undefined;
    },
    async latest() {
      const [row] = await db
        .select()
        .from(workerImagePackages)
        .orderBy(
          desc(workerImagePackages.reportedAt),
          desc(workerImagePackages.digest),
        )
        .limit(1);
      return row === undefined
        ? null
        : {
            digest: imagePackagesDigestSchema.parse(row.digest),
            packages: row.packages,
            reportedAt: row.reportedAt,
          };
    },
    keep: (fence, digest, packages) =>
      db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return { outcome: fenced.outcome };
        const [attempt] = await tx
          .select({ announced: attempts.imagePackagesDigest })
          .from(attempts)
          .where(eq(attempts.id, fence.attemptId));
        const announced = attempt?.announced ?? null;
        if (announced === null) return { outcome: "not_announced" };
        if (announced !== digest) return { outcome: "other_digest" };
        const kept = await tx
          .insert(workerImagePackages)
          .values({ digest, packages })
          .onConflictDoNothing()
          .returning({ digest: workerImagePackages.digest });
        return { outcome: "ok", stored: kept.length > 0 };
      }),
  };
}
