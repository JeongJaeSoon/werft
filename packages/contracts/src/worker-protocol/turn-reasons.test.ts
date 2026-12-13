import { expect, test } from "bun:test";
import {
  CUT_OFF_TURN_REASONS,
  isCutOffTurnReason,
  isLostWorkerTurnReason,
  LOST_WORKER_TURN_REASONS,
} from "./turn-reasons.ts";

test("a lost worker's turn is a cut-off turn; an emergency stop's is only cut off", () => {
  expect([...LOST_WORKER_TURN_REASONS]).toEqual([
    "worker_ownership_lost",
    "worker_gone",
  ]);
  expect([...CUT_OFF_TURN_REASONS]).toEqual([
    "worker_ownership_lost",
    "worker_gone",
    "emergency_stopped",
  ]);
  const read = (reason: string | null | undefined) => [
    isLostWorkerTurnReason(reason),
    isCutOffTurnReason(reason),
  ];
  expect(read("worker_ownership_lost")).toEqual([true, true]);
  expect(read("worker_gone")).toEqual([true, true]);
  expect(read("emergency_stopped")).toEqual([false, true]);
  expect(read("execution_gone")).toEqual([false, false]);
  expect(read(null)).toEqual([false, false]);
  expect(read(undefined)).toEqual([false, false]);
});
