import { expect, test } from "bun:test";
import {
  RUNTIME_SILENT_FORGET_MS,
  runRuntimeExpiry,
} from "./runtime-expiry.ts";

const logger = { info: () => {}, warn: () => {}, error: () => {} };

test("asks for what was silent a day before now, and nothing on a dry pass", async () => {
  const asked: Date[] = [];
  const store = {
    forgetSilent: async (before: Date) => {
      asked.push(before);
      return [];
    },
  };
  const now = new Date("2026-12-24T00:00:00.000Z");
  await runRuntimeExpiry({ logger, dryRun: true, store, now });
  expect(asked).toEqual([]);
  await runRuntimeExpiry({ logger, dryRun: false, store, now });
  expect(RUNTIME_SILENT_FORGET_MS).toBe(86_400_000);
  expect(asked).toEqual([new Date("2026-12-23T00:00:00.000Z")]);
});
