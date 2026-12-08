import type { ExecutionSeats } from "@werft-ai/platform";
import { sql } from "drizzle-orm";

import type { Database } from "../queries.ts";
import { executionSeats } from "../schema.ts";

/**
 * The slot count a scheduler pass runs under, in place of the last one. A
 * pass that settles the same count leaves the row, and its time, as it was.
 */
export async function recordExecutionSeats(
  db: Database,
  seats: ExecutionSeats,
): Promise<void> {
  await db
    .insert(executionSeats)
    .values({ seats: seats.seats, basis: seats.basis })
    .onConflictDoUpdate({
      target: executionSeats.id,
      set: {
        seats: sql`excluded.seats`,
        basis: sql`excluded.basis`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`(${executionSeats.seats}, ${executionSeats.basis})
        IS DISTINCT FROM (excluded.seats, excluded.basis)`,
    });
}

/** What the scheduler last wrote, or null before any pass wrote one. */
export async function recordedExecutionSeats(
  db: Database,
): Promise<ExecutionSeats | null> {
  const [row] = await db
    .select({ seats: executionSeats.seats, basis: executionSeats.basis })
    .from(executionSeats)
    .limit(1);
  return row ?? null;
}
