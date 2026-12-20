import { expect, test } from "bun:test";
import { slackWelcomeSweepStep } from "./welcome-sweep.ts";

function loggerOf() {
  const lines: [string, string, unknown][] = [];
  return {
    lines,
    logger: {
      info: (message: string, fields?: unknown) =>
        void lines.push(["info", message, fields]),
      warn: (message: string, fields?: unknown) =>
        void lines.push(["warn", message, fields]),
    },
  };
}

test("a pass that welcomed says how many, and one that welcomed none says nothing", async () => {
  const sent = loggerOf();
  await slackWelcomeSweepStep(
    async () => ({ sent: 2, waiting: 1 }),
    sent.logger,
  );
  expect(sent.lines).toEqual([
    ["info", "Slack welcome sweep pass", { sent: 2, waiting: 1 }],
  ]);
  const none = loggerOf();
  await slackWelcomeSweepStep(
    async () => ({ sent: 0, waiting: 3 }),
    none.logger,
  );
  expect(none.lines).toEqual([]);
});

test("a pass that fails is logged and does not stop the pass it is a step of", async () => {
  const failed = loggerOf();
  await slackWelcomeSweepStep(async () => {
    throw new Error("db down");
  }, failed.logger);
  expect(failed.lines).toEqual([
    ["warn", "Slack welcome sweep pass failed", { error: "db down" }],
  ]);
});
