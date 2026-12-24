import { isCutOffTurnReason } from "@werft-ai/contracts";
import type { SurfaceUnansweredTurn } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { readStartingRoutines } from "../routines/index.ts";
import { outsideRoutineOfTurn } from "../sessions/index.ts";

type Noted = Pick<SurfaceUnansweredTurn, "outsideRoutine">;

/**
 * `outsideRoutine` of the cut-off turns among these that a person goes on
 * from, by the turn's row id. A deleted routine keeps its name.
 */
export async function outsideRoutinesOf(
  db: Database,
  ended: readonly {
    turnRowId: number;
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
  for (const { turnRowId, workspaceId } of cut) {
    const routine = await outsideRoutineOfTurn(db, workspaceId, turnRowId);
    if (routine === null) continue;
    const ids = routine.id === null ? [] : [routine.id];
    const [row] = await readStartingRoutines(db, workspaceId, ids);
    const outsideRoutine = { name: row?.name ?? null, by: routine.by };
    found.set(turnRowId, { outsideRoutine });
  }
  return found;
}
