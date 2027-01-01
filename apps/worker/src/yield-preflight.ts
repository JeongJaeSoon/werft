import type { AgentRun } from "@werft-ai/runtime-core";
import { type BoundaryStopAsk, isOwnStop } from "./boundary-stop.ts";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import type { WorkerLogger } from "./console-logger.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { messageOf } from "./message-of.ts";
import type { Captured } from "./worker-host-types.ts";

/**
 * How long an interrupted turn's capture gets once the engine has stopped.
 * With the grace before it and finalize after it, the turn settles well
 * before the reconciler fences an interrupt still unsettled at 60s.
 */
export const INTERRUPT_CAPTURE_MS = 30_000;

/** What a drain keeps from the capture to report the turn's end in. */
export const END_REPORT_MS = 5_000;

/**
 * How long this stopped turn's capture gets: all that is left of a drain but
 * `END_REPORT_MS`, and half of it once less than twice that is left.
 */
export function captureBudgetMs(
  timeouts: { interruptCaptureMs?: number },
  abandonsAt = Number.POSITIVE_INFINITY,
): number {
  const left = abandonsAt - performance.now();
  return Math.min(
    timeouts.interruptCaptureMs ?? INTERRUPT_CAPTURE_MS,
    Math.max(left - END_REPORT_MS, left / 2),
  );
}

/**
 * A capture for an interrupted turn, bounded by a budget of its own that
 * starts once the engine has stopped: the interrupt's effect is already
 * recorded (engine_stopped), so the capture no longer shares its grace. One
 * that fails or runs late counts as no checkpoint; a lease it takes after
 * that is let go as soon as it arrives, since nothing will commit what it
 * guards. A drain already under way can only cut it shorter
 * (untilAbandoned).
 */
export function withinCaptureBudget(
  capturing: Promise<Captured>,
  bound: {
    budgetMs: number;
    logger: Pick<WorkerLogger, "warn">;
    /** The turn, as the log lines name it. */
    about: Record<string, unknown>;
    finishCapture(fields: Record<string, unknown>): void;
  },
): Promise<Captured> {
  const { about, budgetMs, logger } = bound;
  const none: Captured = { lease: null, ref: null, failed: true };
  const tolerant = capturing.then(
    (captured) => captured,
    (error: unknown): Captured => {
      logger.warn("worker.checkpoint.failed", {
        ...about,
        reason: messageOf(error),
      });
      return none;
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Captured>((resolve) => {
    timer = setTimeout(() => {
      bound.finishCapture({ budget_ms: budgetMs, outcome: "timeout" });
      logger.warn("worker.checkpoint.late", { ...about, budget_ms: budgetMs });
      tolerant.then(({ lease }) => lease?.release());
      resolve(none);
    }, budgetMs);
  });
  return Promise.race([tolerant, late]).finally(() => clearTimeout(timer));
}

type StopHost = {
  checkpoints: Pick<
    WorkerCheckpointPort,
    "parkBlocked" | "lastCaptureMs" | "workspaceRefused"
  >;
  engines?: Pick<EngineExitWatch, "descendants" | "commands"> | undefined;
  timeouts: Pick<WorkerTimeouts, "interruptCaptureMs">;
  now?: (() => Date) | undefined;
};

/** What last held a worker's own ask back, and until when it stands. */
const held = new WeakMap<BoundaryStopAsk, { why: string; until: number }>();

/**
 * Why a turn stopped before its next tool would leave no checkpoint, judged
 * before the stop: the run takes none, the transcript is past what one
 * holds, or the capture after the stop would refuse or run out of time.
 * The worker's own ask is judged before every tool and declines no turn,
 * so what held it back stands for `INTERRUPT_CAPTURE_MS` once it is judged,
 * and for nine times as long as judging took where that is longer: the turn
 * waits a tenth of its time for this at most.
 */
export async function stopUncovered(
  run: Pick<AgentRun, "ready">,
  resume: string,
  host: StopHost,
  ask?: BoundaryStopAsk,
): Promise<string | undefined> {
  const own = ask !== undefined && isOwnStop(ask.reason) ? ask : undefined;
  const now = () => (host.now?.() ?? new Date()).getTime();
  const from = now();
  const last = own === undefined ? undefined : held.get(own);
  if (last !== undefined && from < last.until) return last.why;
  const why = await uncoveredNow(run, resume, host);
  if (own !== undefined) {
    if (why === undefined) held.delete(own);
    else {
      const at = now();
      const stands = Math.max(INTERRUPT_CAPTURE_MS, 9 * (at - from));
      held.set(own, { why, until: at + stands });
    }
  }
  return why;
}

async function uncoveredNow(
  run: Pick<AgentRun, "ready">,
  resume: string,
  host: StopHost,
): Promise<string | undefined> {
  if (!(await run.ready()).effective.checkpoint) {
    return "The run takes no checkpoints";
  }
  const parked = await host.checkpoints.parkBlocked?.(resume);
  if (parked !== undefined) return parked;
  // A workspace git or the disk cannot read is no ground to refuse every
  // tool left in the turn; it declines like any other block.
  try {
    return await stopBlocked(host);
  } catch (error) {
    return `The workspace could not be judged: ${messageOf(error)}`;
  }
}

/**
 * What the capture after a stop refuses or runs out of time on: a last
 * capture slower than the budget a stopped turn's capture gets, a process
 * still running in the workspace (`background_writer`), or a workspace the
 * capture refuses. A stop with no checkpoint keeps the slot and goes on
 * where it stood, so judging first saves a stop that changes nothing. The
 * cheap reads go first; the workspace is read with git last.
 */
export async function stopBlocked(host: StopHost): Promise<string | undefined> {
  const { checkpoints, engines } = host;
  const budgetMs = host.timeouts.interruptCaptureMs ?? INTERRUPT_CAPTURE_MS;
  const took = checkpoints.lastCaptureMs?.();
  if (took !== undefined && took > budgetMs) {
    return `The last checkpoint took ${took} ms, over the ${budgetMs} ms a stopped turn's capture gets`;
  }
  const running = (await engines?.descendants?.()) ?? [];
  if (running.length > 0) {
    const names = (await engines?.commands?.(running)) ?? [];
    return `Processes still run in the workspace (${(names.length > 0 ? names : running).join(", ")}), which a checkpoint refuses`;
  }
  const refused = await checkpoints.workspaceRefused?.();
  return refused === undefined
    ? undefined
    : `The workspace cannot be checkpointed: ${refused}`;
}
