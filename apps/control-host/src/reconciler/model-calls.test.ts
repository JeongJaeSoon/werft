import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { runUnreportedModelCalls } from "./model-calls.ts";

// Read from the source: the passes after it settle the same calls and take
// their rows away, and nothing fails when none is left to record.
test("a pass records the calls nobody told the end of before any step settles them", () => {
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
