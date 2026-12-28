import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { ScriptedRun } from "./testing/scripted-run.ts";
import {
  captureBudgetMs,
  END_REPORT_MS,
  INTERRUPT_CAPTURE_MS,
  stopUncovered,
} from "./yield-preflight.ts";

test("a workspace that cannot be judged is worded as a log line is", async () => {
  const name = `harbour-${crypto.randomUUID()}`;
  const run = new ScriptedRun();
  const { capabilities } = run;
  run.capabilities = {
    ...capabilities,
    effective: { ...capabilities.effective, checkpoint: true },
  };
  const why = await stopUncovered(run, "resume", {
    checkpoints: {
      workspaceRefused: async () => {
        await readFile(`/nowhere/${name}`);
        return undefined;
      },
    },
    timeouts: {},
  });
  expect(why).toBe("The workspace could not be judged: ENOENT: open");
});

/** The budget with `leftMs` of the drain to go. */
const budget = (leftMs: number) =>
  captureBudgetMs({}, performance.now() + leftMs);

test("a capture gets all a drain has left but the end report, and half once that is less", () => {
  expect(captureBudgetMs({})).toBe(INTERRUPT_CAPTURE_MS);
  expect(budget(INTERRUPT_CAPTURE_MS + END_REPORT_MS + 1_000)).toBe(
    INTERRUPT_CAPTURE_MS,
  );
  // A capture longer than half of what is left still has its time.
  expect(budget(20_000)).toBeGreaterThan(20_000 - END_REPORT_MS - 100);
  expect(budget(20_000)).toBeLessThanOrEqual(20_000 - END_REPORT_MS);
  expect(budget(6_000)).toBeGreaterThan(2_900);
  expect(budget(6_000)).toBeLessThanOrEqual(3_000);
});
