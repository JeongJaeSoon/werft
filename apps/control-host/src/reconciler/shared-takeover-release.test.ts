import { describe, expect, test } from "bun:test";
import { runSharedTakeoverRelease } from "./shared-takeover-release.ts";

function recordingLogger() {
  const lines: { message: string; fields: unknown }[] = [];
  return {
    lines,
    logger: {
      info: (message: string, fields?: unknown) =>
        lines.push({ message, fields }),
      warn: () => {},
      error: () => {},
    },
  };
}

describe("shared takeover release", () => {
  test("logs the sessions it released", async () => {
    const { logger, lines } = recordingLogger();
    const released = await runSharedTakeoverRelease({
      logger,
      dryRun: false,
      release: async () => 2,
    });
    expect(released).toBe(2);
    expect(lines).toEqual([
      {
        message: "Shared sessions released from takeover",
        fields: { sessions: 2 },
      },
    ]);
  });

  test("a dry pass releases nothing", async () => {
    const { logger, lines } = recordingLogger();
    let called = false;
    const released = await runSharedTakeoverRelease({
      logger,
      dryRun: true,
      release: async () => {
        called = true;
        return 1;
      },
    });
    expect(released).toBe(0);
    expect(called).toBe(false);
    expect(lines).toEqual([]);
  });

  test("a pass that finds none says nothing", async () => {
    const { logger, lines } = recordingLogger();
    await runSharedTakeoverRelease({
      logger,
      dryRun: false,
      release: async () => 0,
    });
    expect(lines).toEqual([]);
  });
});
