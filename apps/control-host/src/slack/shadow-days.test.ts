import { describe, expect, test } from "bun:test";
import { slackShadowDayStep } from "./shadow-days.ts";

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

describe("the Slack pass's step ending shadow days", () => {
  test("says how many agents it turned on, and nothing when none", async () => {
    const log = logger();
    await slackShadowDayStep(async () => 2, log);
    await slackShadowDayStep(async () => 0, log);
    expect(log.lines).toEqual([
      {
        level: "info",
        message: "Slack shadow days ended",
        fields: { turnedOn: 2 },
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
        fields: { error: "connection lost" },
      },
    ]);
  });
});
