import {
  ENDED_ADMISSION_STATES,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import type { Database } from "../queries.ts";
import type { sessions, turns } from "../schema.ts";
import { givenUpContext } from "./context-restart.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

/** Whether the turn is over, or a person stops it or started it over. */
export async function turnStopped(
  tx: Database,
  session: Pick<
    typeof sessions.$inferSelect,
    "admissionState" | "contextRestartRequestedAt" | "contextResetTurnSequence"
  >,
  turn: Pick<typeof turns.$inferSelect, "id" | "sequence" | "status">,
): Promise<boolean> {
  return (
    ENDED_ADMISSION_STATES.includes(session.admissionState) ||
    !(UNFINISHED_TURN_STATUSES as readonly string[]).includes(turn.status) ||
    givenUpContext(session, turn.sequence) ||
    (await turnInterruptPending(tx, turn.id))
  );
}
