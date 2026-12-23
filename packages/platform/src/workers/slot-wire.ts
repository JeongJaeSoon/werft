import type { NextInputResponse } from "@werft-ai/contracts";
import type { NextInputResult } from "./ports/worker-unit-of-work.ts";

/**
 * Until when a session's idle worker stays for something the session waits
 * for; null when it waits for nothing that comes soon.
 */
export type WorkerHold = (sessionId: string) => Promise<Date | null>;

/** What a poll's answer tells the worker of its slot, beside any input. */
export async function slotOnWire(
  result: Pick<
    Extract<NextInputResult, { outcome: "ok" }>,
    "input" | "blocked" | "draining" | "stopBackground"
  >,
  sessionId: string,
  holdUntil: WorkerHold | undefined,
): Promise<
  Pick<
    NextInputResponse,
    "draining" | "reason" | "stop_background" | "hold_until"
  >
> {
  const until = result.input ? null : await holdUntil?.(sessionId);
  return {
    ...(result.blocked !== undefined
      ? { draining: true, reason: result.blocked }
      : result.draining === true
        ? { draining: true }
        : {}),
    ...(result.stopBackground ? { stop_background: true } : {}),
    ...(until ? { hold_until: until.toISOString() } : {}),
  };
}
