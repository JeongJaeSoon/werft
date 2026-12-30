import {
  type NextInputResponse,
  TURN_INTERRUPT_REASON,
  WORKER_CHANGE_REASON,
} from "@werft-ai/contracts";
import type { NextInputResult } from "./ports/worker-unit-of-work.ts";

/**
 * What a poll's answer tells its worker to stop: polling, background work,
 * or waiting for a save that keeps failing.
 */
export function stopsOnWire(
  result: Pick<
    Extract<NextInputResult, { outcome: "ok" }>,
    | "blocked"
    | "draining"
    | "leaveUnsaved"
    | "stopBackground"
    | "stoppedByPerson"
    | "workerChange"
  >,
): Pick<
  NextInputResponse,
  | "draining"
  | "leave_unsaved"
  | "reason"
  | "stop_background"
  | "stop_background_for"
> {
  return {
    ...(result.blocked !== undefined
      ? { draining: true, reason: result.blocked }
      : result.draining === true
        ? { draining: true }
        : {}),
    ...(result.stopBackground ? { stop_background: true } : {}),
    ...(result.stoppedByPerson
      ? { stop_background_for: TURN_INTERRUPT_REASON }
      : result.workerChange
        ? { stop_background_for: WORKER_CHANGE_REASON }
        : {}),
    ...(result.leaveUnsaved ? { leave_unsaved: true } : {}),
  };
}
