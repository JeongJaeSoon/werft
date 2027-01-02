import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EngineProcesses } from "./engine-processes.ts";

describe("EngineProcesses", () => {
  test("finds the descendants left under a live engine process", async () => {
    const procRoot = await mkdtemp(join(tmpdir(), "94s-481-proc-"));
    const workspace = await mkdtemp(join(tmpdir(), "94s-481-workspace-"));
    const children = async (pid: number, body: string) => {
      const task = join(procRoot, String(pid), "task", String(pid));
      await mkdir(task, { recursive: true });
      await writeFile(join(task, "children"), body);
    };
    try {
      await children(101, "103 102\n");
      await children(102, "104\n");
      await children(103, "");
      await children(104, "");
      const otherThread = join(procRoot, "101", "task", "201");
      await mkdir(otherThread, { recursive: true });
      await writeFile(join(otherThread, "children"), "105\n");
      await children(105, "");
      await mkdir(join(procRoot, "106"), { recursive: true });
      await symlink(workspace, join(procRoot, "106", "cwd"));
      const engines = new EngineProcesses(procRoot, workspace);
      engines.onSpawn(101, () => {});

      expect(await engines.descendants()).toEqual([102, 103, 104, 105, 106]);
    } finally {
      await rm(procRoot, { force: true, recursive: true });
      await rm(workspace, { force: true, recursive: true });
    }
  });

  test("is alone only with nothing but itself and what started it", async () => {
    const procRoot = await mkdtemp(join(tmpdir(), "alone-proc-"));
    const has = async (pid: number, ppid: number) => {
      await mkdir(join(procRoot, String(pid)), { recursive: true });
      await writeFile(
        join(procRoot, String(pid), "stat"),
        `${pid} (a) b) S ${ppid} 1 1 0\n`,
      );
    };
    try {
      await has(1, 0);
      await has(7, 1);
      await writeFile(join(procRoot, "uptime"), "1\n");
      const engines = new EngineProcesses(procRoot);
      expect(await engines.alone(7)).toBe(true);

      // Detached: a child of init, outside the workspace and the engine.
      await has(9, 1);
      expect(await engines.alone(7)).toBe(false);

      await rm(join(procRoot, "9"), { recursive: true });
      await rm(join(procRoot, "1", "stat"));
      expect(await engines.alone(7)).toBe(false);
    } finally {
      await rm(procRoot, { force: true, recursive: true });
    }
  });

  test("tells which processes neither write a background task's output nor descend from one that does", async () => {
    const procRoot = await mkdtemp(join(tmpdir(), "94s-3749-proc-"));
    const process = async (
      pid: number,
      outputs: { stdout?: string; stderr?: string },
      children = "",
    ) => {
      const root = join(procRoot, String(pid));
      await mkdir(join(root, "task", String(pid)), { recursive: true });
      await writeFile(join(root, "task", String(pid), "children"), children);
      await mkdir(join(root, "fd"));
      const { stdout = "/dev/null", stderr = "/dev/null" } = outputs;
      await symlink(stdout, join(root, "fd", "1"));
      await symlink(stderr, join(root, "fd", "2"));
    };
    try {
      const output = "/tmp/claude/session/tasks/b1.output";
      // The task's shell, its server redirected elsewhere, and a child of that.
      await process(11, { stdout: output }, "12\n");
      await process(12, { stdout: "/w/dev.log" }, "13\n");
      await process(13, {});
      // Orphaned, but still writing the task's output.
      await process(14, { stderr: output });
      // Left by `nohup`, another task's, and one already gone.
      await process(15, { stdout: "/w/nohup.out" });
      await process(16, { stdout: "/tmp/claude/session/tasks/b2.output" });
      const engines = new EngineProcesses(procRoot);

      expect(
        await engines.outsideTasks([11, 12, 13, 14, 15, 16, 99], ["b1"]),
      ).toEqual([15, 16, 99]);
      // A process named by itself goes with its children.
      expect(
        await engines.outsideTasks([11, 12, 13, 14, 15, 16], [], [12]),
      ).toEqual([11, 14, 15, 16]);
    } finally {
      await rm(procRoot, { force: true, recursive: true });
    }
  });

  test("reads a process's CPU time and bytes passed, without the bytes when unreadable", async () => {
    const procRoot = await mkdtemp(join(tmpdir(), "94s-3428-proc-"));
    try {
      // comm may hold spaces and parentheses; the four counted fields are
      // the 14th to the 17th of the line.
      const stat = "301 (a) b c) S 1 1 1 0 -1 0 9 9 9 9 5 7 11 13 20 0 1 0\n";
      for (const pid of [301, 302]) {
        await mkdir(join(procRoot, String(pid)), { recursive: true });
        await writeFile(join(procRoot, String(pid), "stat"), stat);
      }
      await writeFile(
        join(procRoot, "301", "io"),
        "rchar: 100\nwchar: 20\nsyscr: 4\nread_bytes: 4096\ncancelled_write_bytes: 8\n",
      );
      const engines = new EngineProcesses(procRoot);

      expect(await engines.usage([301, 302, 303])).toEqual(
        new Map([
          [301, { cpuTicks: 36, ioBytes: 120 }],
          [302, { cpuTicks: 36, ioBytes: 0 }],
        ]),
      );
    } finally {
      await rm(procRoot, { force: true, recursive: true });
    }
  });

  test("names a process by its command alone, and passes over one that is gone", async () => {
    const procRoot = await mkdtemp(join(tmpdir(), "94s-2370-proc-"));
    try {
      for (const [pid, comm] of [
        [201, "sleep\n"],
        [202, "node\n"],
        [203, "node\n"],
        // A process names its own comm: nothing but a command name survives.
        [204, "x --token=abc $(rm)\n"],
      ] as const) {
        await mkdir(join(procRoot, String(pid)), { recursive: true });
        await writeFile(join(procRoot, String(pid), "comm"), comm);
      }
      const engines = new EngineProcesses(procRoot);

      expect(await engines.commands([201, 202, 203, 204, 999])).toEqual([
        "sleep",
        "node",
        "x--tokenabcrm",
      ]);
    } finally {
      await rm(procRoot, { force: true, recursive: true });
    }
  });

  test("signals what is still there and ignores what is not", () => {
    const engines = new EngineProcesses();
    // No such process: the signal is passed over, not thrown.
    expect(() => engines.signal([2_147_483_646], "SIGTERM")).not.toThrow();
  });

  test("reports exit only once every spawned engine is gone", async () => {
    const engines = new EngineProcesses();
    engines.onSpawn(101, () => {});
    engines.onSpawn(102, () => {});
    const waiting = engines.exited(1_000);

    engines.onExit(101);
    expect(engines.running).toEqual([102]);
    engines.onExit(102);

    expect(await waiting).toBe(true);
    expect(await engines.exited(0)).toBe(true);
  });

  test("gives up after the grace period while one is still running", async () => {
    const engines = new EngineProcesses();
    engines.onSpawn(101, () => {});

    expect(await engines.exited(10)).toBe(false);
    expect(engines.running).toEqual([101]);
  });

  test("kills a straggler for real", async () => {
    const engines = new EngineProcesses();
    const child = Bun.spawn(["sleep", "30"]);
    engines.onSpawn(child.pid, () => child.kill("SIGKILL"));
    void child.exited.then(() => engines.onExit(child.pid));

    expect(await engines.exited(20)).toBe(false);
    await engines.kill();

    expect(await engines.exited(2_000)).toBe(true);
    expect(child.signalCode).toBe("SIGKILL");
  });

  test("kills what the engine started along with it", async () => {
    const procRoot = await mkdtemp(join(tmpdir(), "engine-kill-proc-"));
    const engine = Bun.spawn(["sleep", "30"]);
    const tool = Bun.spawn(["sleep", "30"]);
    try {
      const task = join(
        procRoot,
        String(engine.pid),
        "task",
        String(engine.pid),
      );
      await mkdir(task, { recursive: true });
      await writeFile(join(task, "children"), `${tool.pid}\n`);
      const engines = new EngineProcesses(procRoot);
      engines.onSpawn(engine.pid, () => engine.kill("SIGKILL"));

      await engines.kill();

      await Promise.all([engine.exited, tool.exited]);
      expect(tool.signalCode).toBe("SIGKILL");
    } finally {
      engine.kill("SIGKILL");
      tool.kill("SIGKILL");
      await rm(procRoot, { force: true, recursive: true });
    }
  });

  test("sends no signal to the number of an engine that has exited", async () => {
    const engines = new EngineProcesses();
    const child = Bun.spawn(["true"]);
    await child.exited;
    // Its number went to someone else before its exit was told here.
    const other = Bun.spawn(["sleep", "30"]);
    try {
      engines.onSpawn(other.pid, () => child.kill("SIGKILL"));

      await engines.kill();

      await Bun.sleep(50);
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    } finally {
      other.kill("SIGKILL");
    }
  });
});
