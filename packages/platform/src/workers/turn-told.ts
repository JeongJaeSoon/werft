import type { NextInputResponse, SessionId } from "@werft-ai/contracts";
import { memoryOnWire } from "./memory-wire.ts";
import type { WorkerSessionFiles } from "./ports/session-files.ts";
import type { DeliveredInput } from "./ports/worker-unit-of-work.ts";

type TurnTold = Pick<
  NonNullable<NextInputResponse["input"]>,
  | "files"
  | "erased_files"
  | "clock_note"
  | "memory_access"
  | "memory_folder"
  | "memory_unsaved"
>;

/** What is settled before a turn is handed out: a failure leaves it in line. */
export async function readyForTurn(
  deps: {
    memory?: { settleReaders(sessionId: SessionId): Promise<unknown> };
    sessionFiles?: WorkerSessionFiles;
  },
  sessionId: string,
): Promise<void> {
  await deps.memory?.settleReaders(sessionId as SessionId);
  await deps.sessionFiles?.noteStored(sessionId as SessionId);
}

/**
 * What a turn is handed beside its message: its files, the time now, and what
 * it may do with the agent's memory.
 */
export async function turnTold(
  deps: {
    sessionFiles?: WorkerSessionFiles;
    clockNote?: (sessionId: string, turnId: string) => Promise<string>;
  },
  sessionId: string,
  input: DeliveredInput,
): Promise<TurnTold> {
  const [files, erased, clock] = await Promise.all([
    deps.sessionFiles?.upToTurn(sessionId as SessionId, Number(input.turnId)),
    deps.sessionFiles?.erased(sessionId as SessionId),
    deps.clockNote?.(sessionId, input.turnId),
  ]);
  return {
    ...memoryOnWire(input),
    ...(input.memoryUnsaved === undefined
      ? {}
      : { memory_unsaved: input.memoryUnsaved }),
    ...(files?.length ? { files } : {}),
    ...(erased?.length ? { erased_files: erased } : {}),
    ...(clock === undefined ? {} : { clock_note: clock }),
  };
}
