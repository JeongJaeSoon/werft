import type { IsolationCheckKind } from "@werft-ai/contracts";
import type { StoredIsolationCheck } from "@werft-ai/platform";
import { and, desc, eq, gte, isNotNull, max, or, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { isolationChecks } from "../schema.ts";

export type NewIsolationCheck = Omit<StoredIsolationCheck, "checkedAt"> & {
  readonly kind: IsolationCheckKind;
  readonly node?: string | null;
  /** The Pods the result was read from: a second write for them is dropped. */
  readonly podUid?: string;
};

/** The stored isolation checks, and the database's clock they are judged by. */
export function createPostgresIsolationChecks(db: Database) {
  return {
    now: () => dbNow(db),

    async last(kind: IsolationCheckKind): Promise<StoredIsolationCheck | null> {
      const [row] = await db
        .select({
          checkedAt: isolationChecks.checkedAt,
          fingerprint: isolationChecks.fingerprint,
          verdict: isolationChecks.verdict,
          reasonCodes: isolationChecks.reasonCodes,
          details: isolationChecks.details,
        })
        .from(isolationChecks)
        .where(eq(isolationChecks.kind, kind))
        .orderBy(desc(isolationChecks.checkedAt))
        .limit(1);
      return row ?? null;
    },

    /** When a Docker check last failed, however many ran since. */
    async lastDockerFailureAt(): Promise<Date | null> {
      const [row] = await db
        .select({ at: max(isolationChecks.checkedAt) })
        .from(isolationChecks)
        .where(
          and(
            eq(isolationChecks.kind, "docker"),
            eq(isolationChecks.verdict, "failed"),
          ),
        );
      return row?.at ?? null;
    },

    /** The nodes the last Docker checks ran on, newest first. */
    async lastDockerNodes(limit: number): Promise<string[]> {
      const rows = await db
        .select({ node: isolationChecks.node })
        .from(isolationChecks)
        .where(
          and(
            eq(isolationChecks.kind, "docker"),
            isNotNull(isolationChecks.node),
          ),
        )
        .orderBy(desc(isolationChecks.checkedAt))
        .limit(limit);
      return [...new Set(rows.map((row) => row.node as string))];
    },

    /**
     * Stores a result, and says whether it did. A Docker pass whose check
     * `began` before a failure was stored, by this scheduler or another, is
     * not: what it saw is from before that. One at a time, so neither of two
     * stored at once is missed.
     */
    record(check: NewIsolationCheck, began?: Date): Promise<boolean> {
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('isolation_checks'), hashtext(${check.kind}))`,
        );
        if (began !== undefined && check.verdict === "passed") {
          const [failed] = await tx
            .select({ id: isolationChecks.id })
            .from(isolationChecks)
            .where(
              and(
                eq(isolationChecks.kind, check.kind),
                gte(isolationChecks.checkedAt, began),
                or(
                  eq(isolationChecks.verdict, "failed"),
                  sql`${isolationChecks.details} ? 'session'`,
                ),
              ),
            )
            .limit(1);
          if (failed !== undefined) return false;
        }
        const stored = await tx
          .insert(isolationChecks)
          .values({
            ...check,
            reasonCodes: [...check.reasonCodes],
            podUid: check.podUid ?? null,
          })
          .onConflictDoNothing()
          .returning({ id: isolationChecks.id });
        return stored.length > 0;
      });
    },
  };
}

export type IsolationChecks = ReturnType<typeof createPostgresIsolationChecks>;
