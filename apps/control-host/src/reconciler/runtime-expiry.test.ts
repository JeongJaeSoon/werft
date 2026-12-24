import { expect, test } from "bun:test";
import type { ConversationRuntimeToken } from "@werft-ai/platform";
import {
  RUNTIME_SILENT_FORGET_MS,
  runRuntimeExpiry,
} from "./runtime-expiry.ts";

test("asks for what was silent a day before now, nothing on a dry pass, and logs only what went", async () => {
  const asked: Date[] = [];
  const logged: unknown[] = [];
  const logger = {
    info: (_message: string, fields?: unknown) => logged.push(fields),
    warn: () => {},
    error: () => {},
  };
  let gone: ConversationRuntimeToken[] = [];
  const store = {
    forgetSilent: async (before: Date) => {
      asked.push(before);
      return gone;
    },
  };
  const now = new Date("2026-12-24T00:00:00.000Z");
  await runRuntimeExpiry({ logger, dryRun: true, store, now });
  expect(asked).toEqual([]);
  await runRuntimeExpiry({ logger, dryRun: false, store, now });
  expect(RUNTIME_SILENT_FORGET_MS).toBe(86_400_000);
  expect(asked).toEqual([new Date("2026-12-23T00:00:00.000Z")]);
  expect(logged).toEqual([]);
  gone = [{ seat: "gone-seat" } as ConversationRuntimeToken];
  await runRuntimeExpiry({ logger, dryRun: false, store, now });
  expect(logged).toEqual([{ seats: ["gone-seat"] }]);
});
