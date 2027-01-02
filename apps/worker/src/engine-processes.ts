import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { stderrLogger } from "@werft-ai/observability";
import type { RuntimeProcessObserver } from "@werft-ai/runtime-core";

/**
 * Totals since a process started, reaped children included: CPU time in clock
 * ticks, and bytes it passed through reads and writes, sockets and pipes too.
 */
export type ProcessUsage = { cpuTicks: number; ioBytes: number };

/** What the host needs to know about the engine processes it started. */
export type EngineExitWatch = {
  /** Processes still descended from a live engine at a turn boundary. */
  descendants?(): Promise<number[]>;
  /**
   * Which of `pids` neither write the output of one of the engine's background
   * tasks nor descend from a process that does, or from one of `roots`.
   */
  outsideTasks?(
    pids: readonly number[],
    tasks: readonly string[],
    roots?: readonly number[],
  ): Promise<number[]>;
  /**
   * The command name of each of `pids` still there, once each: the kernel's
   * `comm`, so never an argument or an environment value.
   */
  commands?(pids: readonly number[]): Promise<string[]>;
  /** What each of `pids` still there has used so far. */
  usage?(pids: readonly number[]): Promise<Map<number, ProcessUsage>>;
  /** Signals what `descendants` named; one already gone is passed over. */
  signal?(pids: readonly number[], signal: "SIGTERM" | "SIGKILL"): void;
  /** Whether nothing but this process and its ancestors is left running. */
  alone?(): Promise<boolean>;
  /** Resolves true once every spawned engine has exited, false on timeout. */
  exited(timeoutMs: number): Promise<boolean>;
  /** Engines that have not exited yet. */
  readonly running: number[];
  /**
   * Forces the stragglers down, with every process below them; the host calls
   * it only after `exited` gave up.
   */
  kill(): void | Promise<void>;
};

/** How long the look for an engine's own processes may hold its kill back. */
const KILL_SCAN_MS = 1_000;

/**
 * The only evidence that an engine and its child actually went away.
 * `AgentRun.close()` and `abort()` return nothing and the frame stream can end
 * before the process does, so the host waits on the exit the spawn hook
 * observes rather than on either of those.
 */
export class EngineProcesses
  implements RuntimeProcessObserver, EngineExitWatch
{
  private readonly live = new Map<number, () => void>();
  private readonly waiters = new Set<() => void>();

  constructor(
    private readonly procRoot = "/proc",
    private readonly workspaceRoot?: string,
  ) {}

  get running(): number[] {
    return [...this.live.keys()];
  }

  onSpawn(pid: number, kill: () => void): void {
    this.live.set(pid, kill);
  }

  onExit(pid: number): void {
    this.live.delete(pid);
    if (this.live.size > 0) return;
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  onUnprotected(error: Error): void {
    stderrLogger().error("The engine could not be protected", {
      event: "engine.unprotected",
      error,
    });
  }

  /** Every process below `roots`, adding what it reads to `seen`. */
  private async below(
    roots: readonly number[],
    seen: Set<number>,
  ): Promise<number[]> {
    const descendants: number[] = [];
    const pending = [...roots];
    while (pending.length > 0) {
      const parent = pending.shift() as number;
      const taskRoot = join(this.procRoot, String(parent), "task");
      const tasks = await readdir(taskRoot).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
          throw error;
        },
      );
      const childPids = new Set<number>();
      for (const task of tasks.filter((value) => /^\d+$/.test(value)).sort()) {
        const children = await readFile(
          join(taskRoot, task, "children"),
          "utf8",
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return "";
          throw error;
        });
        for (const value of children.trim().split(/\s+/)) {
          if (/^\d+$/.test(value)) childPids.add(Number(value));
        }
      }
      for (const child of [...childPids].sort((left, right) => left - right)) {
        if (seen.has(child)) continue;
        seen.add(child);
        descendants.push(child);
        pending.push(child);
      }
    }
    return descendants;
  }

  async outsideTasks(
    pids: readonly number[],
    tasks: readonly string[],
    roots: readonly number[] = [],
  ): Promise<number[]> {
    // The engine gives a background shell its task's output file as stdout
    // and stderr, which its children inherit.
    const outputs = tasks.map((task) => `/tasks/${task}.output`);
    const writers = [...roots];
    for (const pid of pids) {
      for (const fd of ["1", "2"]) {
        const target = await readlink(
          join(this.procRoot, String(pid), "fd", fd),
        ).catch(() => "");
        if (outputs.some((output) => target.endsWith(output))) {
          writers.push(pid);
          break;
        }
      }
    }
    const theirs = new Set(writers);
    for (const pid of await this.below(writers, new Set(writers))) {
      theirs.add(pid);
    }
    return pids.filter((pid) => !theirs.has(pid));
  }

  async descendants(): Promise<number[]> {
    const seen = new Set(this.running);
    const descendants = await this.below(this.running, seen);
    if (this.workspaceRoot !== undefined) {
      const processes = await readdir(this.procRoot).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
          throw error;
        },
      );
      const prefix = `${this.workspaceRoot}/`;
      for (const value of processes.filter((entry) => /^\d+$/.test(entry))) {
        const pid = Number(value);
        if (pid === process.pid || this.live.has(pid) || seen.has(pid))
          continue;
        const cwd = await readlink(join(this.procRoot, value, "cwd")).catch(
          (error: NodeJS.ErrnoException) => {
            if (
              error.code === "ENOENT" ||
              error.code === "ENOTDIR" ||
              error.code === "EACCES"
            ) {
              return undefined;
            }
            throw error;
          },
        );
        if (cwd === this.workspaceRoot || cwd?.startsWith(prefix) === true) {
          descendants.push(pid);
        }
      }
    }
    return descendants.sort((left, right) => left - right);
  }

  /**
   * Whether the worker and its ancestors are the only processes left. Wider
   * than `descendants`, which misses one that left both the engine's tree
   * and the workspace. False whenever that cannot be read.
   */
  async alone(self = process.pid): Promise<boolean> {
    const own = new Set<number>();
    try {
      for (let pid = self; pid > 0 && !own.has(pid); ) {
        own.add(pid);
        const stat = await readFile(
          join(this.procRoot, String(pid), "stat"),
          "utf8",
        );
        // Counted from after comm, which may hold spaces and parentheses.
        pid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        if (!Number.isInteger(pid)) return false;
      }
      return (await readdir(this.procRoot)).every(
        (entry) => !/^\d+$/.test(entry) || own.has(Number(entry)),
      );
    } catch {
      return false;
    }
  }

  async commands(pids: readonly number[]): Promise<string[]> {
    const names: string[] = [];
    for (const pid of pids) {
      const comm = await readFile(
        join(this.procRoot, String(pid), "comm"),
        "utf8",
      ).catch(() => "");
      // A process names its own comm: only what a command name is made of.
      const name = comm.trim().replace(/[^A-Za-z0-9._+-]/g, "");
      if (name !== "" && !names.includes(name)) names.push(name);
    }
    return names;
  }

  async usage(pids: readonly number[]): Promise<Map<number, ProcessUsage>> {
    const used = new Map<number, ProcessUsage>();
    for (const pid of pids) {
      const read = (file: string) =>
        readFile(join(this.procRoot, String(pid), file), "utf8").catch(
          () => "",
        );
      const stat = await read("stat");
      if (stat === "") continue;
      // Counted from after comm, which may hold spaces and parentheses:
      // utime, stime, cutime, cstime.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      // Unreadable for a process that changed user: CPU time still tells.
      const io = await read("io");
      used.set(pid, {
        cpuTicks: fields
          .slice(11, 15)
          .reduce((sum, ticks) => sum + Number(ticks), 0),
        ioBytes: [...io.matchAll(/^[rw]char: (\d+)$/gm)].reduce(
          (sum, [, bytes]) => sum + Number(bytes),
          0,
        ),
      });
    }
    return used;
  }

  signal(pids: readonly number[], signal: "SIGTERM" | "SIGKILL"): void {
    for (const pid of pids) {
      try {
        process.kill(pid, signal);
      } catch {
        // Gone already, or not ours to signal: the next look decides.
      }
    }
  }

  async exited(timeoutMs: number): Promise<boolean> {
    if (this.live.size === 0) return true;
    let wake: () => void = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<boolean>((resolve) => {
      wake = () => resolve(true);
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    this.waiters.add(wake);
    try {
      return await done;
    } finally {
      clearTimeout(timer);
      this.waiters.delete(wake);
    }
  }

  async kill(): Promise<void> {
    // Read while the engine lives: once it is gone they are init's children,
    // and nothing tells them from anyone else's.
    const engines = this.running;
    const below = await Promise.race([
      this.below(engines, new Set(engines)).catch(() => []),
      Bun.sleep(KILL_SCAN_MS).then((): number[] => []),
    ]);
    for (const kill of this.live.values()) kill();
    this.signal(below, "SIGKILL");
  }
}
