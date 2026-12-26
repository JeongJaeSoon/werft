import type { NextInputResponse, SessionId } from "@werft-ai/contracts";
import type { WorkerSessionFiles } from "./ports/session-files.ts";

type TurnTold = Pick<
  NonNullable<NextInputResponse["input"]>,
  "files" | "clock_note"
>;

/** What a turn is handed beside its message: its files, and the time now. */
export async function turnTold(
  deps: {
    sessionFiles?: WorkerSessionFiles;
    clockNote?: (sessionId: string, turnId: string) => Promise<string>;
  },
  sessionId: string,
  turnId: string,
): Promise<TurnTold> {
  const [files, clock] = await Promise.all([
    deps.sessionFiles?.upToTurn(sessionId as SessionId, Number(turnId)),
    deps.clockNote?.(sessionId, turnId),
  ]);
  return {
    ...(files?.length ? { files } : {}),
    ...(clock === undefined ? {} : { clock_note: clock }),
  };
}
