import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { runModelCallDays, runUnreportedModelCalls } from "./model-calls.ts";

// Read from the source: the passes after it settle the same calls and take
// their rows away, and nothing fails when none is left to record.
test("a pass records the calls nobody told the end of before any step settles them, and adds up the days", () => {
  const source = ts.createSourceFile(
    "main.ts",
    readFileSync(new URL("./main.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const pass = source.statements.find(
    (one): one is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(one) && one.name?.text === "reconcilerPass",
  );
  const steps = (pass?.body?.statements ?? []).flatMap((one) =>
    ts.isExpressionStatement(one) &&
    ts.isAwaitExpression(one.expression) &&
    ts.isCallExpression(one.expression.expression)
      ? [one.expression.expression.expression.getText(source)]
      : [],
  );
  const recorded = steps.indexOf("runUnreportedModelCalls");
  expect(recorded).toBeGreaterThanOrEqual(0);
  for (const settles of [
    "runEndedAttemptExchangeSettle",
    "runJudgmentExchangeSettle",
    "runConversationCallReconciler",
  ]) {
    expect(steps.indexOf(settles)).toBeGreaterThan(recorded);
  }
  // Days nobody adds up are still counted right, only slowly.
  expect(steps).toContain("runModelCallDays");
});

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
