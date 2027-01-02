import { type SQL, sql } from "drizzle-orm";
import { achievementJudgments } from "../schema.ts";

/**
 * What the judge was asked about each of `sessionIds`, a row for each that
 * was judged: the judgments that called it, its calls, their cost, and the
 * calls counted from an estimate. A judgment of `always` rules alone calls
 * nobody and is not counted.
 */
export const judgeSpendOf = (sessionIds: SQL): SQL => sql`
  SELECT ${achievementJudgments.sessionId} AS session_id,
         (count(*) FILTER (WHERE ${achievementJudgments.calls} > 0))::int AS judgments,
         sum(${achievementJudgments.calls})::int AS calls,
         sum(${achievementJudgments.costUsd}) AS cost_usd,
         sum(${achievementJudgments.estimatedCalls})::int AS estimated_calls
  FROM ${achievementJudgments}
  WHERE ${achievementJudgments.sessionId} IN (${sessionIds})
  GROUP BY ${achievementJudgments.sessionId}`;
