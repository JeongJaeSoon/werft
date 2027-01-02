import type { AgentRun, RuntimeEvent } from "@werft-ai/runtime-core";
import type { WorkerLogger } from "./console-logger.ts";
import { answerKind } from "./turn-stall.ts";

type LoggedTurn = { turnId: string; sent: boolean; answered?: true };

/** Says when the turn's input is written to the engine, if it ever is. */
export function logInputWritten(
  logger: WorkerLogger,
  turn: LoggedTurn,
  run: AgentRun,
): void {
  void run.inputWritten?.().then((written) => {
    if (written) {
      logger.info("worker.turn.input_written", { turn_id: turn.turnId });
    }
  });
}

/**
 * Says once per turn that the engine began to answer its input. What the
 * engine says as it is being stopped answers the stop.
 */
export function logEngineAnswer(
  logger: WorkerLogger,
  turn: LoggedTurn & { interrupting: boolean },
  event: RuntimeEvent,
  stopping: unknown,
): void {
  if (!turn.sent || turn.answered || turn.interrupting) return;
  if (stopping !== undefined) return;
  const kind = answerKind(event);
  if (kind === undefined) return;
  turn.answered = true;
  logger.info("worker.turn.engine_answered", { turn_id: turn.turnId, kind });
}
