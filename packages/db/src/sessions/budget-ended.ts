import { budgetEndedTerminal } from "@werft-ai/contracts";
import { budgetExceeded, type FinalizeInput } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import type { SessionRow } from "./fence.ts";
import { platformInterruptEnded } from "./turn-interrupts.ts";
import { budgetRefusedOnTurn } from "./turn-projections.ts";

/**
 * The proxy refuses a call its session or its budget account cannot hold,
 * and the engine reports that as whatever the refusal looked like to it: a
 * 403 it calls an authentication failure, or a connection error when the
 * regrant cut the exchange. The session's own spend, or the refusal kept on
 * the turn, is what says the budget ended the turn, so the reason and the
 * receipt follow it.
 */
export async function budgetEnded(
  tx: Database,
  { terminal, budget }: Pick<FinalizeInput, "terminal" | "budget">,
  session: SessionRow,
  turnRowId: number,
): Promise<FinalizeInput["terminal"]> {
  if (budgetExceeded(session, budget)) return budgetEndedTerminal(terminal);
  if (terminal.status !== "failed" || terminal.reason !== "api_error") {
    return terminal;
  }
  const [row] = rowsOf<{ refused: boolean }>(
    await tx.execute(
      sql`SELECT ${budgetRefusedOnTurn(sql`${session.id}::uuid`, sql`${turnRowId}::bigint`)} AS refused`,
    ),
  );
  return row?.refused === true ? budgetEndedTerminal(terminal) : terminal;
}

/** The terminal a finished turn keeps: what ended it, over the engine's word. */
export async function turnEnded(
  tx: Database,
  input: Pick<FinalizeInput, "terminal" | "budget">,
  session: SessionRow,
  turnRowId: number,
): Promise<FinalizeInput["terminal"]> {
  const terminal = await budgetEnded(tx, input, session, turnRowId);
  return platformInterruptEnded(tx, turnRowId, terminal);
}
