import { budgetEndedTerminal } from "@werft-ai/contracts";
import {
  budgetExceeded,
  type FinalizeInput,
  type SessionBudget,
} from "@werft-ai/platform";
import type { SessionRow } from "./fence.ts";

/**
 * The proxy refuses a spent session's calls, and the engine reports that as
 * whatever the refusal looked like to it: a 403 it calls an authentication
 * failure, or a connection error when the regrant cut the exchange. The
 * session's own spend is what says the budget ended the turn, so the reason
 * and the receipt follow it.
 */
export function budgetEnded(
  terminal: FinalizeInput["terminal"],
  session: SessionRow,
  budget: SessionBudget,
): FinalizeInput["terminal"] {
  return budgetExceeded(session, budget)
    ? budgetEndedTerminal(terminal)
    : terminal;
}
