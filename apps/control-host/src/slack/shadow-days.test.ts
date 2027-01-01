import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";
import { assembledSource } from "../testing/assembled-source.ts";
import { slackAnsweringStep, slackShadowDayStep } from "./shadow-days.ts";

function logger() {
  const lines: { level: string; message: string; fields: unknown }[] = [];
  return {
    lines,
    info: (message: string, fields?: unknown) =>
      lines.push({ level: "info", message, fields }),
    warn: (message: string, fields?: unknown) =>
      lines.push({ level: "warn", message, fields }),
  };
}

describe("the Slack pass's wiring of the steps on agents' days", () => {
  test("main runs each once, at the pass's own time: the agents answer when called, then the days end, after the channel introductions and before the routines", async () => {
    const source = ts.createSourceFile(
      "main.ts",
      assembledSource(join(import.meta.dir, "main.ts"), import.meta.dir),
      ts.ScriptTarget.Latest,
      true,
    );
    const calls: { name: string; at: number; firstArgument: string }[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        calls.push({
          name: node.expression.text,
          at: node.getStart(),
          firstArgument: node.arguments[0]?.getText() ?? "",
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    const named = (name: string) => calls.filter((call) => call.name === name);
    const [step, ...more] = named("slackShadowDayStep");
    expect(more).toEqual([]);
    expect(step?.firstArgument).toBe(
      "() => endShadowDays(db, new Date(), settings.batchSize)",
    );
    const answering = named("slackAnsweringStep");
    expect(answering.map((call) => call.firstArgument)).toEqual([
      "() => raiseToAnswering(db, new Date(), settings.batchSize)",
    ]);
    const [introductions] = named("slackChannelIntroductionStep");
    const [routines] = named("slackRoutinesThenOutbox");
    expect(introductions?.at).toBeLessThan(answering[0]?.at ?? Number.NaN);
    expect(answering[0]?.at).toBeLessThan(step?.at ?? Number.NaN);
    expect(step?.at).toBeLessThan(routines?.at ?? Number.NaN);
  });
});

describe("the Slack pass's steps on agents' days", () => {
  test("say how many agents each moved, and nothing when none", async () => {
    const log = logger();
    await slackAnsweringStep(async () => 3, log);
    await slackAnsweringStep(async () => 0, log);
    await slackShadowDayStep(async () => 2, log);
    await slackShadowDayStep(async () => 0, log);
    expect(log.lines).toEqual([
      {
        level: "info",
        message: "Slack agents answer when called",
        fields: { agents: 3 },
      },
      {
        level: "info",
        message: "Slack shadow days ended",
        fields: { agents: 2 },
      },
    ]);
  });

  test("a step that fails is logged and does not fail the pass", async () => {
    const log = logger();
    await slackShadowDayStep(async () => {
      throw new Error("connection lost");
    }, log);
    expect(log.lines).toEqual([
      {
        level: "warn",
        message: "Slack shadow days pass failed",
        fields: { error: new Error("connection lost") },
      },
    ]);
  });
});
