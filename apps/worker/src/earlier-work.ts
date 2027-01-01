import {
  ASKER_GONE_REASON,
  BACKGROUND_TASKS_STOPPED_SUBTYPE,
  STOPPED_SUBAGENT,
} from "@werft-ai/contracts";
import type { AgentRun } from "@werft-ai/runtime-core";
import type { WorkerLogger } from "./console-logger.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import type { EventPublisher } from "./event-publisher.ts";
import { messageOf } from "./message-of.ts";
import { settledWithin } from "./waits.ts";
import {
  CHECKPOINT_PROCESS_POLL_MS,
  OUTSIDE_TURN_CHECKPOINT,
} from "./worker-host-types.ts";

export type EarlierWorkDeps = {
  readonly attemptId: string;
  readonly engines: EngineExitWatch | undefined;
  readonly logger: WorkerLogger;
  readonly publisher: EventPublisher | undefined;
  /** How long each of the engine's stop, SIGTERM and SIGKILL is waited out. */
  readonly stopWaitMs: number | undefined;
  /** The turn that may still be written to, if one is. */
  openTurn(): string | null;
  sleep(ms: number): Promise<void>;
};

/**
 * Which turn left each background task and process running, so that the work
 * of one turn can be stopped while another runs.
 */
export class EarlierWork {
  private tasks = new Map<string, string>();
  private processes = new Map<number, string>();
  private stopping = false;
  private notices = 0;
  /** Said to be stopped already, and still there. */
  private told = new Set<number>();

  constructor(private readonly deps: EarlierWorkDeps) {}

  /** What is being stopped may outlive its place on the engine's list. */
  get beingStopped(): boolean {
    return this.stopping;
  }

  /**
   * Read right before a turn's input goes out: whatever runs by then and is
   * not on record was left by the turn before it, `last`.
   */
  async turnStarts(run: AgentRun, last: string | undefined): Promise<void> {
    if (last === undefined) return;
    const live = (run.backgroundTasks?.() ?? []).map(({ id }) => id);
    this.tasks = new Map(live.map((id) => [id, this.tasks.get(id) ?? last]));
    try {
      const below = (await this.deps.engines?.descendants?.()) ?? [];
      this.processes = new Map(
        below.map((pid) => [pid, this.processes.get(pid) ?? last]),
      );
    } catch (error) {
      this.deps.logger.warn("worker.earlier_work.unread", {
        reason: messageOf(error),
      });
    }
  }

  /**
   * Stops what the turns `of` left running and nothing else. Asked again with
   * every heartbeat, so one that did not get it all is made up for by the next.
   */
  async stop(run: AgentRun, of: readonly string[]): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    try {
      await this.stopOnce(run, new Set(of));
    } catch (error) {
      this.deps.logger.warn("worker.earlier_work.not_stopped", {
        reason: messageOf(error),
      });
    } finally {
      this.stopping = false;
    }
  }

  private async stopOnce(run: AgentRun, of: Set<string>): Promise<void> {
    const { engines, stopWaitMs = OUTSIDE_TURN_CHECKPOINT.stopSignalWaitMs } =
      this.deps;
    const live = run.backgroundTasks?.() ?? [];
    const tasks = live.filter(({ id }) => of.has(this.tasks.get(id) ?? ""));
    const ids = tasks.map(({ id }) => id);
    // Kept as they are found: a child outlives the parent it was known by.
    const roots = new Set(
      [...this.processes].flatMap(([pid, turn]) => (of.has(turn) ? [pid] : [])),
    );
    const theirs = async (): Promise<number[]> => {
      const below = (await engines?.descendants?.()) ?? [];
      const outside = new Set(
        (await engines?.outsideTasks?.(below, ids, [...roots])) ??
          below.filter((pid) => !roots.has(pid)),
      );
      const found = below.filter((pid) => !outside.has(pid));
      for (const pid of found) roots.add(pid);
      return found;
    };
    let left = await theirs();
    if (ids.length === 0 && left.length === 0) return;
    const anew = ids.length > 0 || left.some((pid) => !this.told.has(pid));
    const commands = (await engines?.commands?.(left)) ?? [];
    if (tasks.some(({ command }) => command === null)) {
      commands.push(STOPPED_SUBAGENT);
    }
    // First by the engine, which then does not read them as finished.
    await settledWithin(
      run.stopTasks?.(ids) ?? Promise.resolve(),
      stopWaitMs,
    ).catch(() => false);
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      left = await theirs();
      if (left.length === 0) break;
      engines?.signal?.(left, signal);
      const deadline = performance.now() + stopWaitMs;
      while (left.length > 0 && performance.now() < deadline) {
        await this.deps.sleep(CHECKPOINT_PROCESS_POLL_MS);
        left = await theirs();
      }
    }
    for (const id of ids) this.tasks.delete(id);
    for (const pid of roots) {
      if (!left.includes(pid)) this.processes.delete(pid);
    }
    this.told = new Set(left);
    if (!anew) return;
    this.deps.logger.warn("worker.earlier_work.stopped", {
      commands,
      turns: [...of],
      left: left.length,
    });
    this.notices += 1;
    this.deps.publisher?.publish(
      [
        {
          id: `background-stopped:${this.deps.attemptId}:earlier:${this.notices}`,
          event: "system",
          data: {
            type: "system",
            subtype: BACKGROUND_TASKS_STOPPED_SUBTYPE,
            commands: [...new Set(commands)],
            reason: ASKER_GONE_REASON,
          },
        },
      ],
      this.deps.openTurn(),
    );
  }
}
