import { expect, test } from "bun:test";
import { runModelCallDays, runUnreportedModelCalls } from "./model-calls.ts";

test("a pass that fails is logged by its error's name alone, and the passes after it still run", async () => {
  const lines: unknown[] = [];
  const logger = {
    info: (message: string, fields?: unknown) => lines.push([message, fields]),
    warn: (message: string, fields?: unknown) => lines.push([message, fields]),
  };
  const asked: unknown[] = [];
  await runUnreportedModelCalls({
    dryRun: true,
    logger,
    record: async (options) => {
      asked.push(options);
      return { unreported: 2 };
    },
  });
  await runUnreportedModelCalls({
    dryRun: false,
    logger,
    record: async () => {
      throw new TypeError("a row's contents");
    },
  });
  expect(asked).toEqual([{ dryRun: true, limit: 100 }]);
  expect(lines).toEqual([
    ["Unreported model calls recorded", { dry_run: true, unreported_count: 2 }],
    ["Unreported model calls not recorded", { error: "TypeError" }],
  ]);
});

test("days are added up but in a dry run, told of when there were any, and a failure ends nothing", async () => {
  const lines: unknown[] = [];
  const logger = {
    info: (message: string, fields?: unknown) => lines.push([message, fields]),
    warn: (message: string, fields?: unknown) => lines.push([message, fields]),
  };
  const fail = async () => {
    throw new TypeError("a row's contents");
  };
  await runModelCallDays({ dryRun: true, logger, addUp: fail });
  for (const told of [
    { added: 2, rewritten: 1 },
    { added: 0, rewritten: 0 },
  ]) {
    await runModelCallDays({ dryRun: false, logger, addUp: async () => told });
  }
  await runModelCallDays({ dryRun: false, logger, addUp: fail });
  expect(lines).toEqual([
    ["Days of model calls added up", { added_count: 2, rewritten_count: 1 }],
    ["Days of model calls not added up", { error: "TypeError" }],
  ]);
});
