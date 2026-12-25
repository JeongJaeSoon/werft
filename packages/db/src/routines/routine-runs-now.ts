import { and, eq, exists, or } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { routineRuns, routines } from "./schema.ts";

/**
 * Whether a routine's row lets its run act now: it is on, or it is paused and
 * a run a person started is open.
 */
export const routineRunsNow = (db: Database) =>
  or(
    eq(routines.state, "on"),
    and(
      eq(routines.state, "paused"),
      exists(
        db
          .select({ id: routineRuns.id })
          .from(routineRuns)
          .where(
            and(
              eq(routineRuns.routineId, routines.id),
              eq(routineRuns.state, "open"),
              routineRuns.manual,
            ),
          ),
      ),
    ),
  );
