import { runTokenPauseDue } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { RoutineRunTokensParticipation } from "../sessions/index.ts";
import { routineRuns, routines } from "./schema.ts";

/**
 * A session pauses between turns once a routine run open in it has used the
 * tokens its routine allows one run, counted as runTokenPauseDue counts.
 */
export const routineRunTokens: RoutineRunTokensParticipation = {
  async routineRunTokensDue(tx, sessionId) {
    const runs = await tx
      .select({
        maxTokens: routines.runTokenMax,
        runStartTokens: routineRuns.sessionTokensAtStart,
      })
      .from(routineRuns)
      .innerJoin(routines, eq(routines.id, routineRuns.routineId))
      .where(
        and(
          eq(routineRuns.sessionId, sessionId),
          eq(routineRuns.state, "open"),
        ),
      );
    return (spend) =>
      runs.some(
        ({ maxTokens, runStartTokens }) =>
          runStartTokens !== null &&
          runTokenPauseDue({ maxTokens, runStartTokens, ...spend }),
      );
  },
};
