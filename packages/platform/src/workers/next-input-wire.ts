import {
  type NextInputResponse,
  WORKER_CHANGE_REASON,
} from "@werft-ai/contracts";
import type { NextInputResult } from "./ports/worker-unit-of-work.ts";

type Handed = Extract<NextInputResult, { outcome: "ok" }>;

/** Whether the poll is to tell its worker to go, or to stop what holds it. */
export const tellsToGo = (
  result: Pick<Handed, "draining" | "leaveUnsaved" | "stopBackground">,
): boolean =>
  (result.draining ?? result.stopBackground ?? result.leaveUnsaved) === true;

const STOP_AGAIN_MS = 2_000;

/**
 * How soon a waiting poll reads again though nothing new is announced:
 * `soonMs` when a seat handover's row was held. A person's stop is told on
 * every poll while it is open, so the `first` read of a poll that finds it
 * most likely follows an answer that told of it, and a worker of an older
 * release polls again with no pause: that poll is answered a little later.
 */
export const readAgainIn = (
  result: Pick<Handed, "handoverUnread" | "stoppedByPerson">,
  first: boolean,
  soonMs: number,
): number | undefined =>
  result.handoverUnread === true
    ? soonMs
    : first && result.stoppedByPerson === true
      ? STOP_AGAIN_MS
      : undefined;

/**
 * What a poll's answer tells its worker to stop: polling, background work,
 * or waiting for a save that keeps failing.
 */
export function stopsOnWire(
  result: Pick<
    Handed,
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
  | "stopped_by_person"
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
    ...(result.stoppedByPerson ? { stopped_by_person: true } : {}),
    ...(result.leaveUnsaved ? { leave_unsaved: true } : {}),
  };
}
