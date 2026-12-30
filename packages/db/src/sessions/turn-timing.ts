import {
  type TurnContext,
  type TurnTiming,
  turnContextReportSchema,
  turnPhasesReportSchema,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { and, inArray, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";

function stored(resultJson: unknown, key: string): unknown {
  return resultJson !== null &&
    typeof resultJson === "object" &&
    !Array.isArray(resultJson)
    ? (resultJson as Record<string, unknown>)[key]
    : undefined;
}

/** What the turn's worker reported of the model's context; a shape this build cannot read is none. */
export function turnContextOf(resultJson: unknown): TurnContext | null {
  const parsed = turnContextReportSchema.safeParse(
    stored(resultJson, "context"),
  );
  return parsed.success ? parsed.data : null;
}

/**
 * Where a turn's time went. Queueing and startup are read off the control
 * plane's clock: the turn waited for a launch when the worker that took it
 * was launched after the turn came. What the worker reported is spans of its
 * own clock, so the two clocks are never compared: the time from delivery to
 * the end the worker did not account for is the finalize, counted with the
 * worker's wrap-up.
 */
export function turnTimingOf(
  turn: {
    createdAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
    resultJson: unknown;
  },
  launchedAt: Date | null,
): TurnTiming | null {
  if (turn.startedAt === null) return null;
  const created = turn.createdAt.getTime();
  const started = turn.startedAt.getTime();
  const launched = launchedAt?.getTime();
  const waitedForLaunch =
    launched !== undefined && launched > created && launched <= started;
  const queuedUntil = waitedForLaunch ? launched : started;
  const base = {
    queued_ms: Math.max(0, queuedUntil - created),
    startup_ms: Math.max(0, started - queuedUntil),
  };
  const unreported = {
    model_ms: null,
    tool_ms: null,
    approval_wait_ms: null,
    finishing_ms: null,
  };
  if (turn.endedAt === null) return { ...base, ...unreported, total_ms: null };
  const ended = turn.endedAt.getTime();
  const total_ms = Math.max(0, ended - created);
  const phases = turnPhasesReportSchema.safeParse(
    stored(turn.resultJson, "phases_ms"),
  );
  if (!phases.success) return { ...base, ...unreported, total_ms };
  const { run, model, tool, approval_wait, wrap_up } = phases.data;
  return {
    ...base,
    model_ms: model,
    tool_ms: tool,
    approval_wait_ms: approval_wait,
    finishing_ms: wrap_up + Math.max(0, ended - started - run),
    total_ms,
  };
}

// What the finished turns ran, summed per session: idle, paused and
// waiting time between turns falls outside every turn.
export async function finishedTurnTimes(
  executor: Database,
  ids: string[],
): Promise<Map<string, number>> {
  return new Map(
    (
      await executor
        .select({
          sessionId: turns.sessionId,
          ms: sql<string>`coalesce(sum(extract(epoch from ${turns.endedAt} - ${turns.startedAt}) * 1000), 0)`,
        })
        .from(turns)
        .where(
          and(
            inArray(turns.sessionId, ids),
            isNotNull(turns.startedAt),
            isNotNull(turns.endedAt),
          ),
        )
        .groupBy(turns.sessionId)
    ).map((row) => [row.sessionId, Math.max(0, Math.round(Number(row.ms)))]),
  );
}

/** The turns of the sessions `ids` that have yet to end. */
export const unfinishedTurns = (executor: Database, ids: string[]) =>
  executor
    .select({
      sessionId: turns.sessionId,
      sequence: turns.sequence,
      status: turns.status,
    })
    .from(turns)
    .where(
      and(
        inArray(turns.sessionId, ids),
        inArray(turns.status, UNFINISHED_TURN_STATUSES),
      ),
    );
