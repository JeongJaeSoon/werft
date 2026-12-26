import { expect, test } from "bun:test";
import { slackPublishNoticeStep } from "./publish-notices.ts";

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

test("a pass that sent notices says how many, and one that sent none says nothing", async () => {
  const sent = loggerOf();
  await slackPublishNoticeStep(
    async () => ({ sent: 2, waiting: 1 }),
    sent.logger,
  );
  expect(sent.lines).toEqual([
    ["info", "Slack publish notices pass", { sent: 2, waiting: 1 }],
  ]);
  const none = loggerOf();
  await slackPublishNoticeStep(
    async () => ({ sent: 0, waiting: 3 }),
    none.logger,
  );
  expect(none.lines).toEqual([]);
});

test("the DM step logs under its own name, and its failure is logged and stops nothing", async () => {
  const sent = loggerOf();
  await slackPublishNoticeStep(
    async () => ({ sent: 1, waiting: 0 }),
    sent.logger,
    "DMs",
  );
  await slackPublishNoticeStep(
    async () => {
      throw new Error("db down");
    },
    sent.logger,
    "DMs",
  );
  expect(sent.lines).toEqual([
    ["info", "Slack publish DMs pass", { sent: 1, waiting: 0 }],
    ["warn", "Slack publish DMs pass failed", { error: new Error("db down") }],
  ]);
});

test("a pass that fails is logged and does not stop the pass it is a step of", async () => {
  const failed = loggerOf();
  await slackPublishNoticeStep(async () => {
    throw new Error("db down");
  }, failed.logger);
  expect(failed.lines).toEqual([
    [
      "warn",
      "Slack publish notices pass failed",
      { error: new Error("db down") },
    ],
  ]);
  const odd = loggerOf();
  await slackPublishNoticeStep(async () => {
    throw "boom";
  }, odd.logger);
  expect(odd.lines).toEqual([
    ["warn", "Slack publish notices pass failed", { error: "boom" }],
  ]);
});
