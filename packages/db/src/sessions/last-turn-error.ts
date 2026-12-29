import {
  isLostWorkerTurnReason,
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_STALLED_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  agentErrorJson,
  isPlainAgentErrorCode,
} from "@werft-ai/contracts/agent-error";
import { and, desc, eq, isNotNull, lt, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { notBeforeInput } from "./status-sets.ts";
import { type BudgetEnd, budgetEndOfTurn } from "./turn-projections.ts";

/** The line before the error of the turn before, in the turn after it. */
export const LAST_TURN_LINE = "[Werft] Your last turn did not finish:";

type EndedTurn = Pick<
  typeof turns.$inferSelect,
  "status" | "terminalReason" | "errorCode"
> & {
  /** The refusal kept on it; null where the session's own total ended it. */
  budgetEnd: BudgetEnd | null;
};

const BUDGET_ENDS = {
  budget_held: "BUDGET_HELD",
  budget_too_small: "BUDGET_TOO_SMALL",
  budget_zero: "BUDGET_ZERO",
  no_budget: "BUDGET_EXCEEDED",
  session_limit: "SESSION_LIMIT",
} as const satisfies Record<BudgetEnd, string>;

/**
 * Why a turn ended before its answer, for the agent; null for one that ended
 * well, or that a person or the platform stopped to go on later.
 */
export function turnError(turn: EndedTurn): AgentError | null {
  if (turn.status === "outcome_unknown") return agentError("RECOVERY_REQUIRED");
  if (turn.status !== "failed") return null;
  if (isLostWorkerTurnReason(turn.terminalReason)) {
    return agentError("TURN_CUT_OFF");
  }
  switch (turn.terminalReason) {
    case TURN_BUDGET_EXCEEDED_REASON:
      return agentError(BUDGET_ENDS[turn.budgetEnd ?? "session_limit"], {
        fill: { action: "finish the turn" },
      });
    case TURN_EMERGENCY_STOPPED_REASON:
    case TURN_CONVERSATION_HIDDEN_REASON:
      return agentError("TURN_STOPPED");
    case TURN_STORAGE_UNAVAILABLE_REASON:
      return agentError("TURN_NOT_SAVED");
    case TURN_STALLED_REASON:
      return agentError("TURN_STALLED");
    case "turn_timeout":
      return agentError("TURN_TIMED_OUT");
  }
  // An API answer's code is worded for a call that was refused, and tells a
  // turn's end only where a turn ends with it.
  return isPlainAgentErrorCode(turn.errorCode) && turn.errorCode !== "FORBIDDEN"
    ? agentError(turn.errorCode)
    : agentError("TURN_FAILED");
}

/**
 * The line a turn's input starts with when the one an engine was given before
 * it failed. Read from that turn's row, which no longer changes, so every
 * delivery of the turn says the same.
 */
export async function lastTurnErrorLine(
  tx: Database,
  turn: Pick<typeof turns.$inferSelect, "sessionId" | "sequence">,
): Promise<string | null> {
  const [last] = await tx
    .select({
      status: turns.status,
      terminalReason: turns.terminalReason,
      errorCode: turns.errorCode,
      // Named in full: the select drops the table's name of its own columns,
      // and the events read inside have columns of the same names.
      budgetEnd: budgetEndOfTurn(sql`turns.session_id`, sql`turns.id`),
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        lt(turns.sequence, turn.sequence),
        isNotNull(turns.deliveryStartedAt),
        ne(turns.status, "cancelled"),
        notBeforeInput,
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  const error = last === undefined ? null : turnError(last);
  return error === null ? null : `${LAST_TURN_LINE}\n${agentErrorJson(error)}`;
}
