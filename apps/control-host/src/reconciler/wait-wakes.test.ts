import { describe, expect, test } from "bun:test";
import { runWaitWakePass } from "./wait-wakes.ts";

const NOTHING = { woken: 0, held: 0, ended: 0, waiting: 0, failed: 0 };

function world(applied = NOTHING, broken?: string) {
  const lines: { message: string; fields: unknown }[] = [];
  const line = (message: string, fields?: unknown) => {
    lines.push({ message, fields });
  };
  let passes = 0;
  return {
    lines,
    passes: () => passes,
    input: {
      logger: { info: line, warn: line, error: line },
      wake: async (onError: (waitId: string, error: unknown) => void) => {
        passes += 1;
        if (broken !== undefined) onError(broken, new Error("cut"));
        return applied;
      },
    },
  };
}

describe("the reconciler's wait pass", () => {
  test("switched off, or dry, it wakes nothing", async () => {
    const { input, passes } = world({ ...NOTHING, woken: 1 });
    await runWaitWakePass({ ...input, dryRun: false, waits: "off" });
    await runWaitWakePass({ ...input, dryRun: true, waits: "on" });
    expect(passes()).toBe(0);
  });

  test("says what it did, and which wait it could not judge", async () => {
    const quiet = world();
    await runWaitWakePass({ ...quiet.input, dryRun: false, waits: "on" });
    expect(quiet.passes()).toBe(1);
    expect(quiet.lines).toEqual([]);

    const applied = { ...NOTHING, woken: 1, failed: 1 };
    const busy = world(applied, "wait-1");
    await runWaitWakePass({ ...busy.input, dryRun: false, waits: "on" });
    expect(busy.lines).toEqual([
      {
        message: "Wait not judged",
        fields: { wait_id: "wait-1", error: "Error: cut" },
      },
      { message: "Waits judged", fields: applied },
    ]);
  });
});
