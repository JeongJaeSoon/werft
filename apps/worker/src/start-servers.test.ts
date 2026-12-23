import { describe, expect, test } from "bun:test";
import type { AgentRun } from "@werft-ai/runtime-core";
import {
  onlyStartServers,
  runsStartLine,
  stopStartServers,
} from "./start-servers.ts";

const LINES = ["bun dev", "cd app && npm run serve", "redis-server --port 1"];

describe("runsStartLine", () => {
  test.each([
    "bun dev",
    "  bun dev  ",
    "cd /workspace/web && bun dev",
    "bun dev > /tmp/dev.log 2>&1",
    "bun dev >> dev.log 2>&1 &",
    "bun dev &> dev.log",
    "cd app && npm run serve",
    "cd /workspace/web && cd app && npm run serve 2>&1",
  ])("%s is a start server", (command) => {
    expect(runsStartLine(command, LINES)).toBe(true);
  });

  test.each([
    "bun dev && bun test",
    "bun test && bun dev",
    "bun dev | tee dev.log",
    "bun dev; sleep 600",
    "PORT=2 bun dev",
    "npm run serve && sleep 1",
    "cd $(mktemp -d) && bun dev",
    "nohup bun dev",
    "bun devtools",
    "redis-server --port 2",
  ])("%s is the agent's own work", (command) => {
    expect(runsStartLine(command, LINES)).toBe(false);
  });

  test("reads no redirect inside quotes a command ends on", () => {
    expect(runsStartLine('sh -c "x > b"', ['sh -c "x > a"'])).toBe(false);
  });
});

function runWith(tasks: (string | null)[]) {
  const stopped: string[] = [];
  const run = {
    backgroundTasks: () =>
      tasks.map((command, index) => ({ id: `t${index}`, command })),
    stopShellTasks: async (only: (command: string) => boolean) => {
      for (const command of [...tasks]) {
        if (command === null || !only(command)) continue;
        stopped.push(command);
        tasks.splice(tasks.indexOf(command), 1);
      }
    },
  } as unknown as AgentRun;
  return { run, stopped };
}

const host = (left: () => number[]) => ({
  waitMs: 1_000,
  pollMs: 1,
  sleep: (ms: number) => Bun.sleep(ms),
  halted: () => false,
  running: async () => left(),
});

describe("start servers among background tasks", () => {
  test("only when every task is one", () => {
    expect(onlyStartServers(runWith(["bun dev"]).run, LINES)).toBe(true);
    expect(onlyStartServers(runWith([]).run, LINES)).toBe(false);
    expect(onlyStartServers(runWith(["bun dev", null]).run, LINES)).toBe(false);
    expect(onlyStartServers(runWith(["bun dev", "x"]).run, LINES)).toBe(false);
    expect(onlyStartServers({} as AgentRun, LINES)).toBe(false);
  });

  test("stops them alone and waits for their processes to be gone", async () => {
    const { run, stopped } = runWith(["bun dev"]);
    let scans = 0;
    const left = () => (++scans < 3 ? [10] : []);
    expect(await stopStartServers(run, LINES, host(left))).toEqual(["bun dev"]);
    expect(stopped).toEqual(["bun dev"]);
    expect(scans).toBe(3);
  });

  test("leaves the agent's tasks and does not wait for their processes", async () => {
    const { run, stopped } = runWith(["bun dev", "bun test"]);
    let scans = 0;
    expect(
      await stopStartServers(
        run,
        LINES,
        host(() => [++scans]),
      ),
    ).toEqual(["bun dev"]);
    expect(stopped).toEqual(["bun dev"]);
    expect(scans).toBe(0);
  });

  test("does not wait past its deadline for a scan that never answers", async () => {
    const { run } = runWith(["bun dev"]);
    const stopped = await stopStartServers(run, LINES, {
      ...host(() => []),
      waitMs: 50,
      running: () => new Promise<number[]>(() => {}),
    });
    expect(stopped).toEqual(["bun dev"]);
  });

  test("does nothing when none runs", async () => {
    const { run, stopped } = runWith(["bun test"]);
    expect(
      await stopStartServers(
        run,
        LINES,
        host(() => []),
      ),
    ).toEqual([]);
    expect(stopped).toEqual([]);
  });
});
