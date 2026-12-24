import {
  type NextInputResponse,
  WORKER_CHANGE_REASON,
} from "@werft-ai/contracts";
import type { NextInputResult } from "./ports/worker-unit-of-work.ts";

/** What a poll's answer tells its worker to stop: polling, or background work. */
export function stopsOnWire(
  result: Pick<
    Extract<NextInputResult, { outcome: "ok" }>,
    "blocked" | "draining" | "stopBackground" | "workerChange"
  >,
): Pick<
  NextInputResponse,
  "draining" | "reason" | "stop_background" | "stop_background_for"
> {
  return {
    ...(result.blocked !== undefined
      ? { draining: true, reason: result.blocked }
      : result.draining === true
        ? { draining: true }
        : {}),
    ...(result.stopBackground ? { stop_background: true } : {}),
    ...(result.workerChange
      ? { stop_background_for: WORKER_CHANGE_REASON }
      : {}),
  };
}
