import { isCutOffTurnReason } from "@werft-ai/contracts";
import type { SurfaceUnansweredTurn } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { readStartingRoutines } from "../routines/index.ts";
import { cutRequestTrace, outsideRoutineOfTurn } from "../sessions/index.ts";

type Noted = Pick<SurfaceUnansweredTurn, "outsideRoutine" | "reachedOutside">;

/**
 * What the notices of the cut-off turns among these that a person goes on
 * from add, by the turn's row id. A deleted routine keeps its name.
 */
export async function cutTurnNotesOf(
  db: Database,
  ended: readonly {
    turnRowId: number;
    sessionId: string;
    turnId: number;
    workspaceId: string;
    terminalReason: string | null;
    cutTurnRetry: SurfaceUnansweredTurn["cutTurnRetry"];
  }[],
): Promise<Map<number, Noted>> {
  const found = new Map<number, Noted>();
  const cut = ended.filter(
    (turn) =>
      isCutOffTurnReason(turn.terminalReason) && turn.cutTurnRetry !== "again",
  );
  for (const { turnRowId, sessionId, turnId, workspaceId } of cut) {
    const noted: Noted = {};
    const trace = await cutRequestTrace(db, { sessionId, sequence: turnId });
    if (trace !== null) {
      noted.reachedOutside = true;
    }
    const routine = await outsideRoutineOfTurn(db, workspaceId, turnRowId);
    if (routine !== null) {
      const ids = routine.id === null ? [] : [routine.id];
      const [row] = await readStartingRoutines(db, workspaceId, ids);
      noted.outsideRoutine = { name: row?.name ?? null, by: routine.by };
    }
    found.set(turnRowId, noted);
  }
  return found;
}
