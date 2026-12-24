import type { UnjoinedBindings } from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { surfaceBindings } from "../schema.ts";
import {
  bindingColumns,
  recordOf,
  writeReceipt,
} from "./surface-binding-record.ts";

export function createPostgresUnjoinedBindings(db: Database): UnjoinedBindings {
  return {
    dropUnjoined: ({ principal, bindingId, revision }) =>
      db.transaction(async (tx) => {
        const dropped = await tx
          .update(surfaceBindings)
          .set({
            status: "revoked",
            revokedAt: DB_NOW,
            revision: sql`${surfaceBindings.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(
            and(
              eq(surfaceBindings.id, bindingId),
              eq(surfaceBindings.revision, revision),
              isNull(surfaceBindings.revokedAt),
              sql`${surfaceBindings.membership} IS DISTINCT FROM 'joined'`,
            ),
          )
          .returning({ id: surfaceBindings.id });
        if (dropped.length === 0) return;
        const [row] = await tx
          .select(bindingColumns)
          .from(surfaceBindings)
          .where(eq(surfaceBindings.id, bindingId));
        if (row === undefined)
          throw new Error("surface binding lost in its tx");
        await writeReceipt(tx, principal, recordOf(row), undefined, {
          reason: "not_joined",
        });
      }),
  };
}
