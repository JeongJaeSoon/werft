import type { ViewMark } from "@werft-ai/contracts";
import type { ViewMarkOwner } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { viewMarks } from "../schema.ts";

const ownMark = (owner: ViewMarkOwner, view: ViewMark) =>
  and(
    eq(viewMarks.workspaceId, owner.workspaceId),
    eq(viewMarks.userId, owner.userId),
    eq(viewMarks.view, view),
  );

export async function readViewMark(
  db: Database,
  owner: ViewMarkOwner,
  view: ViewMark,
): Promise<Date | null> {
  const [row] = await db
    .select({ seenAt: viewMarks.seenAt })
    .from(viewMarks)
    .where(ownMark(owner, view));
  return row?.seenAt ?? null;
}

/**
 * Moves the mark forward to `seenAt` and answers the mark as stored. A time
 * before the stored one leaves it as it was, so a late write from another tab
 * never brings back what was already seen; a time ahead of the database clock
 * is cut to it, so a fast browser clock cannot pass over what has not
 * happened yet.
 */
export async function markViewSeen(
  db: Database,
  owner: ViewMarkOwner,
  view: ViewMark,
  seenAt: Date,
): Promise<Date> {
  const capped = sql<Date>`LEAST(${seenAt.toISOString()}::timestamptz, ${DB_NOW})`;
  const [row] = await db
    .insert(viewMarks)
    .values({ ...owner, view, seenAt: capped })
    .onConflictDoUpdate({
      target: [viewMarks.workspaceId, viewMarks.userId, viewMarks.view],
      set: {
        seenAt: sql`GREATEST(${viewMarks.seenAt}, excluded.seen_at)`,
      },
    })
    .returning({ seenAt: viewMarks.seenAt });
  if (!row) throw new Error("view mark upsert returned no row");
  return row.seenAt;
}
