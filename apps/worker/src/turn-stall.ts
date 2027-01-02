import { eventEngineEvent } from "@werft-ai/contracts";
import type {
  AgentRun,
  EventCodec,
  RuntimeEvent,
} from "@werft-ai/runtime-core";
import type { EngineExitWatch, ProcessUsage } from "./engine-processes.ts";
import { parkReadinessOf } from "./park-readiness.ts";
import { within } from "./worker-host-types.ts";

/**
 * While something waits on a person the clock cannot run out, and it is
 * looked at this often, so the wait's end starts it over within this much.
 */
export const STALL_WAIT_RECHECK_MS = 1_000;

export type StallWatch = {
  /** Engine activity: the clock starts over. */
  touch(): void;
  stop(): void;
};

/**
 * A silent tool's processes are at work when, over one sample, they used
 * this much CPU time (ticks of 10 ms) or passed this many bytes. A poll that
 * only sleeps and looks stays well under both.
 */
export const WORK_SAMPLE_MS = 60_000;
export const WORKING_CPU_TICKS = 100;
export const WORKING_IO_BYTES = 1024 * 1024;

/**
 * Whether a tool the engine is running still moves, judged by what the
 * processes under the engine use over a sample. With no tool running, or
 * nothing to read, the answer is no. So it is past `until`, the end of the
 * turn's time: that limit lets a running tool finish, and one that spins
 * would otherwise never end.
 */
export async function toolWorking(
  engines: Pick<EngineExitWatch, "descendants" | "usage"> | undefined,
  run: AgentRun,
  stallAfterMs: number,
  until: number,
): Promise<boolean> {
  const readiness = parkReadinessOf(run);
  // A background task alone is no tool running: it would keep a hung model
  // request alive for as long as the task is busy.
  if (readiness.ok || readiness.reason !== "tool_executing") return false;
  if (readiness.background || performance.now() >= until) return false;
  const sampleMs = Math.min(stallAfterMs, WORK_SAMPLE_MS);
  // A read of /proc that never answers must not hold the stall off.
  const sample = () =>
    within(
      (async () =>
        (await engines?.usage?.((await engines.descendants?.()) ?? [])) ??
        new Map<number, ProcessUsage>())(),
      sampleMs,
    );
  const before = await sample();
  if (!before) return false;
  await new Promise((resolve) => setTimeout(resolve, sampleMs));
  let cpuTicks = 0;
  let ioBytes = 0;
  for (const [pid, used] of (await sample()) ?? []) {
    cpuTicks += used.cpuTicks - (before.get(pid)?.cpuTicks ?? 0);
    ioBytes += used.ioBytes - (before.get(pid)?.ioBytes ?? 0);
  }
  return cpuTicks >= WORKING_CPU_TICKS || ioBytes >= WORKING_IO_BYTES;
}

/** What `watchStall` times a turn that starts now by. */
export function stallClock(
  host: {
    engines?: Parameters<typeof toolWorking>[0];
    timeouts: { maxTurnMs: number };
  },
  run: AgentRun,
  stallAfterSec: number,
) {
  const afterMs = stallAfterSec * 1000;
  const until = performance.now() + host.timeouts.maxTurnMs;
  return {
    afterMs,
    working: () => toolWorking(host.engines, run, afterMs, until),
  };
}

/**
 * Calls `onStall` once `afterMs` passes with no `touch`. While `waiting`
 * holds, the time does not run out: it starts over from when the wait ends.
 * It starts over too when `working` answers yes as the time runs out.
 */
export function watchStall(options: {
  afterMs: number;
  waiting: () => boolean;
  working?: () => Promise<boolean>;
  onStall: () => void;
}): StallWatch {
  let lastActivity = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const arm = (ms: number) => {
    timer = setTimeout(check, ms);
  };
  const check = () => {
    const now = performance.now();
    if (options.waiting()) {
      lastActivity = now;
      arm(Math.min(options.afterMs, STALL_WAIT_RECHECK_MS));
      return;
    }
    const left = lastActivity + options.afterMs - now;
    if (left > 0) {
      arm(left);
      return;
    }
    timer = undefined;
    if (options.working === undefined) return options.onStall();
    void judge(options.working);
  };
  const judge = async (working: () => Promise<boolean>) => {
    const silentSince = lastActivity;
    const moving = await working().catch(() => false);
    // The turn may have ended, spoken or begun to wait while it was looked at.
    if (stopped) return;
    if (moving) lastActivity = performance.now();
    if (lastActivity !== silentSince || options.waiting()) return check();
    options.onStall();
  };
  arm(options.afterMs);
  return {
    touch: () => {
      lastActivity = performance.now();
    },
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * Whether an engine event is activity. A running tool's progress beat, sent
 * every half minute or so, says only that the tool has not returned: nothing
 * came out of it, so it does not hold the clock off. Without the runtime's
 * codec the beat cannot be told apart, and every event counts. A piece of a
 * model answer still streaming does count: bytes came, unlike a request
 * that stays open with nothing arriving.
 */
export function isActivity(
  event: RuntimeEvent,
  codec: EventCodec | undefined,
): boolean {
  if (event.type !== "public" || codec === undefined) return true;
  const neutral = codec.withNeutralFields(event.event);
  return eventEngineEvent(neutral.data)?.name !== "tool_progress";
}

/**
 * What shows that the engine is answering the turn's input, as the log names
 * it; undefined for an event that does not. A system event comes before the
 * model is asked, and a warning says that it did not answer.
 */
export function answerKind(event: RuntimeEvent): string | undefined {
  if (event.type === "public") {
    return event.event.event === "system" ? undefined : event.event.event;
  }
  return event.type === "model.activity" ||
    event.type === "tool.called" ||
    event.type === "turn.ended"
    ? event.type
    : undefined;
}
