import type { NextInputResponse } from "@werft-ai/contracts";
import { stopsOnWire } from "./next-input-wire.ts";
import type { NextInputResult } from "./ports/worker-unit-of-work.ts";

/**
 * Until when a session's idle worker stays for something the session waits
 * for; null when it waits for nothing that comes soon.
 */
export type WorkerHold = (sessionId: string) => Promise<Date | null>;

/** What a poll's answer tells the worker of its slot, beside any input. */
export async function slotOnWire(
  result: Parameters<typeof stopsOnWire>[0] &
    Pick<Extract<NextInputResult, { outcome: "ok" }>, "input">,
  sessionId: string,
  holdUntil: WorkerHold | undefined,
): Promise<
  ReturnType<typeof stopsOnWire> & Pick<NextInputResponse, "hold_until">
> {
  const until = result.input ? null : await holdUntil?.(sessionId);
  return {
    ...stopsOnWire(result),
    ...(until ? { hold_until: until.toISOString() } : {}),
  };
}
