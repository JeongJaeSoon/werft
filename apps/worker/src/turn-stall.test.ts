import { describe, expect, test } from "bun:test";
import type { AgentRun, ParkReadiness } from "@werft-ai/runtime-core";
import type { ProcessUsage } from "./engine-processes.ts";
import {
  toolWorking,
  WORKING_CPU_TICKS,
  WORKING_IO_BYTES,
  watchStall,
} from "./turn-stall.ts";

function run(reason: "tool_executing" | "not_supported"): AgentRun {
  const readiness: ParkReadiness = { ok: false, reason };
  return { parkable: () => readiness } as unknown as AgentRun;
}

/** Engines showing `before` at the first look and `after` at the second. */
function engines(
  before: [number, ProcessUsage][],
  after: [number, ProcessUsage][],
) {
  const looks = [before, after];
  return {
    descendants: async () => [1, 2],
    usage: async () => new Map(looks.shift()),
  };
}

const used = (cpuTicks: number, ioBytes = 0) => ({ cpuTicks, ioBytes });
const later = () => performance.now() + 60_000;

describe("toolWorking", () => {
  const cases: [string, [number, ProcessUsage][], boolean][] = [
    [
      "CPU time across processes",
      [
        [1, used(1_000 + WORKING_CPU_TICKS / 2)],
        [2, used(1_000 + WORKING_CPU_TICKS / 2)],
      ],
      true,
    ],
    ["bytes passed", [[1, used(1_000, WORKING_IO_BYTES + 500)]], true],
    [
      "a process started during the sample",
      [[3, used(WORKING_CPU_TICKS)]],
      true,
    ],
    [
      "a little of both",
      [
        [1, used(999 + WORKING_CPU_TICKS, WORKING_IO_BYTES + 499)],
        [2, used(1_000)],
      ],
      false,
    ],
  ];
  for (const [name, after, working] of cases) {
    test(`${name}: ${working ? "working" : "not working"}`, async () => {
      const before: [number, ProcessUsage][] = [
        [1, used(1_000, 500)],
        [2, used(1_000)],
      ];
      expect(
        await toolWorking(
          engines(before, after),
          run("tool_executing"),
          1,
          later(),
        ),
      ).toBe(working);
    });
  }

  test("with no tool executing, past the turn's time or with no engines, not working", async () => {
    const busy = () => engines([], [[1, used(WORKING_CPU_TICKS)]]);
    expect(await toolWorking(busy(), run("not_supported"), 1, later())).toBe(
      false,
    );
    expect(
      await toolWorking(busy(), run("tool_executing"), 1, performance.now()),
    ).toBe(false);
    expect(
      await toolWorking(undefined, run("tool_executing"), 1, later()),
    ).toBe(false);
  });

  test("a busy background task alone is no tool running", async () => {
    const background = {
      parkable: () => ({
        ok: false,
        reason: "tool_executing",
        background: true,
      }),
    } as unknown as AgentRun;
    expect(
      await toolWorking(
        engines([], [[1, used(WORKING_CPU_TICKS)]]),
        background,
        1,
        later(),
      ),
    ).toBe(false);
  });

  test.each([
    ["first", 0],
    ["second", 1],
  ])("a %s read of /proc that never answers is no work", async (_n, hangs) => {
    let reads = 0;
    const stuck = {
      descendants: async () => [1],
      usage: () =>
        reads++ === hangs
          ? new Promise<Map<number, ProcessUsage>>(() => {})
          : Promise.resolve(new Map([[1, used(WORKING_CPU_TICKS)]])),
    };
    expect(await toolWorking(stuck, run("tool_executing"), 20, later())).toBe(
      false,
    );
  });

  test("a sample is no longer than the stall time", async () => {
    const started = performance.now();
    await toolWorking(engines([], []), run("tool_executing"), 20, later());
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("watchStall", () => {
  /** A watch whose look at the tool is answered by the test. */
  function watched() {
    let stalls = 0;
    let looks = 0;
    let answer: (moving: boolean) => void = () => {};
    let fail: (error: Error) => void = () => {};
    let waiting = false;
    const watch = watchStall({
      afterMs: 20,
      waiting: () => waiting,
      working: () => {
        looks += 1;
        return new Promise<boolean>((resolve, reject) => {
          answer = resolve;
          fail = reject;
        });
      },
      onStall: () => {
        stalls += 1;
      },
    });
    return {
      watch,
      stalls: () => stalls,
      looks: () => looks,
      answer: (moving: boolean) => answer(moving),
      fail: () => fail(new Error("unreadable")),
      wait: (value: boolean) => {
        waiting = value;
      },
    };
  }

  test("a look that ends after the watch stopped does nothing", async () => {
    const t = watched();
    await Bun.sleep(30);
    t.watch.stop();
    t.answer(false);
    await Bun.sleep(30);
    expect(t.stalls()).toBe(0);
  });

  test("activity during the look starts the clock over", async () => {
    const t = watched();
    await Bun.sleep(30);
    t.watch.touch();
    t.answer(false);
    await Bun.sleep(5);
    expect(t.stalls()).toBe(0);
    await Bun.sleep(30);
    expect(t.looks()).toBe(2);
    t.watch.stop();
  });

  test("a wait on a person that began during the look holds the stall", async () => {
    const t = watched();
    await Bun.sleep(30);
    t.wait(true);
    t.answer(false);
    await Bun.sleep(5);
    expect(t.stalls()).toBe(0);
    t.watch.stop();
  });

  test("a look that fails is a stall", async () => {
    const t = watched();
    await Bun.sleep(30);
    t.fail();
    await Bun.sleep(5);
    expect(t.stalls()).toBe(1);
    t.watch.stop();
  });
});
