import { expect, test } from "bun:test";
import {
  CUT_OFF_TURN_REASONS,
  isCutOffTurnReason,
  isLostWorkerTurnReason,
  LOST_WORKER_TURN_REASONS,
} from "./turn-reasons.ts";

test("a lost worker's turn is a cut-off turn; an emergency stop's, a storage outage's and a hidden conversation's are only cut off", () => {
  expect([...LOST_WORKER_TURN_REASONS]).toEqual([
    "worker_ownership_lost",
    "worker_gone",
  ]);
  expect([...CUT_OFF_TURN_REASONS]).toEqual([
    "worker_ownership_lost",
    "worker_gone",
    "emergency_stopped",
    "storage_unavailable",
    "conversation_hidden",
  ]);
  const read = (reason: string | null | undefined) => [
    isLostWorkerTurnReason(reason),
    isCutOffTurnReason(reason),
  ];
  expect(read("worker_ownership_lost")).toEqual([true, true]);
  expect(read("worker_gone")).toEqual([true, true]);
  expect(read("emergency_stopped")).toEqual([false, true]);
  // The worker closes the turn itself, so nothing takes it for a lost
  // worker's and runs it again.
  expect(read("storage_unavailable")).toEqual([false, true]);
  expect(read("execution_gone")).toEqual([false, false]);
  expect(read(null)).toEqual([false, false]);
  expect(read(undefined)).toEqual([false, false]);
});
