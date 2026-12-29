import { and, asc, inArray, isNotNull, isNull, not } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { withoutManager } from "./relations.ts";

export type OwnershipReconciled = { flagged: string[]; cleared: string[] };

/**
 * The one place `ownerless_since` is written, from the judgement every read
 * makes (`withoutManager`): stamped on up to `limit` agents found ownerless
 * that carry none, cleared on up to `limit` that carry one and are not
 * (someone administers them again, or they are archived). Whichever way an
 * agent lost or regained its managers, the mark follows at a later pass, both
 * ways: the next one, unless more than `limit` changed at once or another
 * write holds the row, which is skipped until then. Deleted agents are left
 * as they are. A dry run reports what it would change.
 */
export async function reconcileAgentOwnership(
  db: Database,
  input: { limit: number; dryRun: boolean },
): Promise<OwnershipReconciled> {
  const pick = (flag: boolean) => {
    const ownerless = withoutManager(db);
    return db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          notDeleted(agents),
          flag
            ? and(isNull(agents.ownerlessSince), ownerless)
            : and(isNotNull(agents.ownerlessSince), not(ownerless)),
        ),
      )
      .orderBy(asc(agents.id))
      .limit(input.limit);
  };
  const apply = async (flag: boolean): Promise<string[]> => {
    if (input.dryRun) return (await pick(flag)).map(({ id }) => id);
    const rows = await db
      .update(agents)
      .set({ ownerlessSince: flag ? DB_NOW : null })
      .where(inArray(agents.id, pick(flag).for("update", { skipLocked: true })))
      .returning({ id: agents.id });
    return rows.map(({ id }) => id);
  };
  return { flagged: await apply(true), cleared: await apply(false) };
}
