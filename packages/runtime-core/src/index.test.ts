import { describe, expect, test } from "bun:test";
import {
  type AgentRun,
  type AgentRuntime,
  pendingWakeupsOf,
  type RuntimeStartConfig,
} from "./index.ts";

describe("runtime-core contracts", () => {
  test("RuntimeStartConfig carries the mode instead of separate entry points", () => {
    const fresh: RuntimeStartConfig = {
      correlationId: "c",
      cwd: "/w",
      home: "/h",
      mode: "new",
      model: "m",
      permissionMode: "default",
      tools: [],
    };
    const resumed: RuntimeStartConfig = {
      ...fresh,
      mode: "resume",
      resume: "s",
    };
    // @ts-expect-error resume mode needs the handle
    const invalid: RuntimeStartConfig = { ...fresh, mode: "resume" };
    expect([fresh.mode, resumed.mode, invalid.mode]).toEqual([
      "new",
      "resume",
      "resume",
    ]);
  });

  // `satisfies` fails the type check on a member missing here or one the
  // interface no longer has; the runtime assertion cannot see either.
  test("the listed members are exactly AgentRuntime's and AgentRun's", () => {
    const runtimeMembers = {
      descriptor: true,
      start: true,
    } satisfies Record<keyof AgentRuntime, true>;
    const runMethods = {
      abort: true,
      answer: true,
      close: true,
      events: true,
      finishInput: true,
      holdAdmission: true,
      holdsInput: true,
      inputWritten: true,
      interrupt: true,
      leaseCheckpoint: true,
      parkable: true,
      pendingWakeups: true,
      prepareCheckpoint: true,
      ready: true,
      send: true,
      stopShellTasks: true,
      stopSubagents: true,
      stopTasks: true,
      backgroundTasks: true,
    } satisfies Record<keyof AgentRun, true>;
    expect(Object.keys(runtimeMembers)).toHaveLength(2);
    expect(Object.keys(runMethods)).toHaveLength(19);
  });

  test("a run without pendingWakeups reads as having none; one with it as it says", () => {
    const without = {} as AgentRun;
    const withOne = {
      pendingWakeups: () => [1_800_000_000_000],
    } as unknown as AgentRun;
    expect(pendingWakeupsOf(without)).toEqual([]);
    expect(pendingWakeupsOf(withOne)).toEqual([1_800_000_000_000]);
  });
});
