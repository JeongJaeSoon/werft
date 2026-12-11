import { expect, test } from "bun:test";
import { onStopSignals, type StopSignal } from "./role-start.ts";

// A real signal would reach the test runner's own handlers, so process.on and
// process.once are recorders while onStopSignals runs.
function registrations(once: boolean) {
  const added: Array<[string, StopSignal, () => void]> = [];
  const { on, once: onceOriginal } = process;
  process.on = ((signal: StopSignal, listener: () => void) => {
    added.push(["on", signal, listener]);
    return process;
  }) as typeof process.on;
  process.once = ((signal: StopSignal, listener: () => void) => {
    added.push(["once", signal, listener]);
    return process;
  }) as typeof process.once;
  const stopped: StopSignal[] = [];
  try {
    onStopSignals((signal) => stopped.push(signal), { once });
  } finally {
    process.on = on;
    process.once = onceOriginal;
  }
  for (const [, , listener] of added) listener();
  return { how: added.map(([how, signal]) => `${how} ${signal}`), stopped };
}

test("onStopSignals listens once to each stop signal when asked once", () => {
  expect(registrations(true)).toEqual({
    how: ["once SIGTERM", "once SIGINT"],
    stopped: ["SIGTERM", "SIGINT"],
  });
});

test("onStopSignals keeps listening to each stop signal when not asked once", () => {
  expect(registrations(false)).toEqual({
    how: ["on SIGTERM", "on SIGINT"],
    stopped: ["SIGTERM", "SIGINT"],
  });
});
