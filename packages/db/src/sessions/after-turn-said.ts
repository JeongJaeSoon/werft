import type { Database } from "../queries.ts";
import { afterTurnEvents } from "./turn-projections.ts";

/**
 * What a post of an after-turn result tells: the events of each result whose
 * words are in it (heldWith), the result's own alone when none was held with
 * it. Each result's in order, and the results too.
 */
export function saidAfterTurn(
  db: Database,
  of: {
    sessionId: string;
    turnRowId: number;
    attemptId: string;
    resultId: number | string;
    previousId: number | string | null;
    held: { id: number; previous: number | null }[] | null;
  },
) {
  const { held, resultId, previousId, ...turn } = of;
  return Promise.all(
    (held ?? [{ id: resultId, previous: previousId }]).map(
      async ({ id, previous }) =>
        (
          await afterTurnEvents(db, {
            ...turn,
            resultId: id,
            previousId: previous,
          })
        ).reverse(),
    ),
  );
}
