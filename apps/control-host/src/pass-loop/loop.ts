import { rename, writeFile } from "node:fs/promises";
import { reportFailure } from "@werft-ai/observability";
import { onStopSignals } from "../role-start.ts";

/**
 * Runs a role's passes in a child process, forever. This loop is what turns
 * a pass into a service: a pass that hangs is stopped and counted as a
 * failure, a run of failures ends the process so the restart policy engages,
 * and every pass leaves its outcome in a status file the healthcheck
 * (`health.ts`) reads. Passes run in a child rather than in-process, because
 * only a process can be killed whatever it is stuck in. Passes never overlap:
 * the next starts after the last one has answered or exited, killed or not.
 *
 * The child (`main.ts <role> --serve`, see `servePasses`) runs one pass per
 * IPC request and stays for the next, because starting bun and loading a
 * role's modules costs several times the pass itself and an idle loop would
 * spend most of a core on it. Each pass still opens and ends its own pool,
 * but the Slack role's, which a person waits on: it keeps the first one's. A
 * pass that fails, is stopped or times out takes its child with it, so the next
 * pass starts in a fresh process; a child that dies between passes is a failure
 * too. A command that exits after one pass (`--once`) works as well: its exit
 * code is the outcome.
 *
 * A `wakeup` ends the wait between passes early, so a pass starts when there
 * is work rather than at the next interval; the interval still runs passes
 * for any wake that never comes. A pass that answers `more` left work it
 * stopped short of, and the next one starts as it would after a wake.
 */

export type PassLoopConfig = {
  intervalMs: number;
  passTimeoutMs: number;
  // SIGTERM asks a pass to stop at its next safe point; SIGKILL after this.
  killGraceMs: number;
  maxConsecutiveFailures: number;
  statusFile: string;
};

/**
 * One role's loop. `healthStaleSec` stays above `intervalSec` +
 * `passTimeoutSec`: two successes can be that far apart, and a shorter window
 * reads a healthy loop as stale between them. Only `${prefix}_STATUS_FILE`
 * is read from the environment.
 */
export type PassLoopRole = {
  prefix: string;
  intervalSec: number;
  passTimeoutSec: number;
  maxConsecutiveFailures: number;
  healthStaleSec: number;
  stopGraceSec: number;
  statusFile: string;
};

export const PASS_LOOP_ROLES = {
  // The reconciler keeps the original settings and status-file contract.
  reconciler: {
    prefix: "RECONCILER",
    intervalSec: 10,
    // Above the ~45s a frozen database takes to fail a pass on its own
    // (JOB_POOL_TIMEOUTS); this is the watchdog for everything else.
    passTimeoutSec: 60,
    maxConsecutiveFailures: 3,
    healthStaleSec: 90,
    // Every write is a transaction re-judged under row locks, so a pass
    // ended anywhere loses nothing; the grace only lets it roll back.
    stopGraceSec: 10,
    statusFile: "/tmp/reconciler-status.json",
  },
  scheduler: {
    prefix: "SCHEDULER",
    intervalSec: 5,
    // Above one worker's whole stop: the backend's stop grace plus the
    // request that asks for it.
    passTimeoutSec: 180,
    maxConsecutiveFailures: 3,
    healthStaleSec: 200,
    // A stopped pass stops before the next reservation. A Docker stop cut
    // short here is not: the daemon carries it on, and the next pass
    // removes what it leaves.
    stopGraceSec: 30,
    statusFile: "/tmp/scheduler-status.json",
  },
  // SLACK_ROLE, not SLACK: the SLACK_* names belong to Slack settings.
  slack: {
    prefix: "SLACK_ROLE",
    // A wake starts the pass that has work; the interval is for a lost
    // notice and for work that comes due with time.
    intervalSec: 10,
    passTimeoutSec: 60,
    maxConsecutiveFailures: 3,
    healthStaleSec: 90,
    stopGraceSec: 10,
    statusFile: "/tmp/slack-status.json",
  },
} as const satisfies Record<string, PassLoopRole>;

export type PassLoopRoleName = keyof typeof PASS_LOOP_ROLES;

/**
 * A pass that found nothing it may do (another pass holds the scheduler's
 * lock) exits with this: neither a success, which would keep a blocked loop
 * looking healthy, nor a failure, which would restart a loop that is fine.
 * EX_TEMPFAIL from sysexits.h.
 */
export const PASS_SKIPPED_EXIT = 75;

/**
 * A pass that did all it could, but left a session it cannot help this pass:
 * a launch waiting out its backoff, one just given up on, a replacement
 * budget spent. Not a success, so health says so; not a failure
 * because a restart fixes none of it — the state is in the database — and
 * would stop scheduling for every other session while one crash-loops.
 * Next to PASS_SKIPPED_EXIT; sysexits.h has nothing that means this.
 */
export const PASS_DEGRADED_EXIT = 76;

/**
 * A pass that did nothing, as the API has not yet carried out the recorded
 * deletions on this database: one restored from a backup still has what was
 * deleted since. Neither a success nor a failure, and no restart ends it, so
 * the loop asks again soon and `--alive` keeps passing.
 */
export const PASS_WAITING_EXIT = 77;
const WAITING_RETRY_MS = 1_000;
const WAITING_LOG_EVERY_MS = 60_000;

/** Why such a pass did nothing, as its log, its health and `--once` say it. */
export const WAITING_REASON =
  "waiting for the api to carry out the recorded deletions on this database; its log says how far it is";

export type PassLoopEnvironment = Readonly<Record<string, string | undefined>>;

export function passLoopConfigFromEnv(
  environment: PassLoopEnvironment,
  role: PassLoopRole,
): PassLoopConfig {
  return {
    intervalMs: role.intervalSec * 1000,
    passTimeoutMs: role.passTimeoutSec * 1000,
    killGraceMs: role.stopGraceSec * 1000,
    maxConsecutiveFailures: role.maxConsecutiveFailures,
    statusFile: statusFileFromEnv(environment, role),
  };
}

export function statusFileFromEnv(
  environment: PassLoopEnvironment,
  role: PassLoopRole,
): string {
  return environment[`${role.prefix}_STATUS_FILE`] ?? role.statusFile;
}

/** What the last passes did; the healthcheck and an operator read it. */
export type PassStatus = {
  loopStartedAt: string;
  passes: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureReason: string | null;
  lastSkippedAt: string | null;
  // A pass that completed but reported a session it could not help. It
  // keeps the loop fresh like a success; lastSuccessAt stays clean passes only.
  lastDegradedAt: string | null;
  // Set while the passes do nothing but wait (PASS_WAITING_EXIT).
  waiting: { since: string; lastAt: string } | null;
  lastPassDurationMs: number | null;
  consecutiveFailures: number;
  // Set while a pass runs: past it, the pass is stuck until the kill lands.
  passDeadlineAt: string | null;
};

export type PassLoopLogger = {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

type PassOutcome =
  | { outcome: "succeeded"; more: boolean }
  | { outcome: "skipped" }
  | { outcome: "waiting" }
  | { outcome: "degraded"; more: boolean }
  | { outcome: "failed"; reason: string };

/**
 * What a serving pass answers: its exit code, and `more` when it stopped at
 * its time with work it could go on with at once. The loop then starts the
 * next pass without waiting out the interval.
 */
export type PassAnswer = { code: number; more?: boolean };

/**
 * Resolves with the process exit code: 1 once `maxConsecutiveFailures`
 * passes in a row failed, 0 when `signal` stopped the loop. On `signal` no
 * new pass starts and the running one is asked to stop (SIGTERM), then
 * killed once `killGraceMs` has passed.
 */
export async function runPassLoop(input: {
  name: string;
  command: readonly string[];
  /** Set for every pass on top of this process's own environment. */
  env?: Readonly<Record<string, string>>;
  config: PassLoopConfig;
  logger: PassLoopLogger;
  signal?: AbortSignal;
  now?: () => Date;
  wakeup?: PassWakeup;
}): Promise<number> {
  const { name, command, config, logger, signal, wakeup } = input;
  const env =
    input.env === undefined ? undefined : { ...Bun.env, ...input.env };
  const now = input.now ?? (() => new Date());
  const status: PassStatus = {
    loopStartedAt: now().toISOString(),
    passes: 0,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastFailureReason: null,
    lastSkippedAt: null,
    lastDegradedAt: null,
    waiting: null,
    lastPassDurationMs: null,
    consecutiveFailures: 0,
    passDeadlineAt: null,
  };
  await writeStatus(config.statusFile, status, logger);
  let child: PassChild | undefined;
  // Whether a wake, not the interval, started the pass: a pass that finds
  // work without one is a wake that never came.
  let woken = false;
  let waitingLogDue = 0;
  try {
    while (!signal?.aborted) {
      status.passDeadlineAt = new Date(
        now().getTime() + config.passTimeoutMs,
      ).toISOString();
      await writeStatus(config.statusFile, status, logger);
      // A stop that arrived during the write must not start a pass: its abort
      // listener would be added after the event and never forward SIGTERM.
      if (signal?.aborted) break;
      // What woke the loop before here, this pass covers.
      wakeup?.taken();
      const started = performance.now();
      let result: PassOutcome;
      if (child !== undefined && !running(child.process)) {
        result = {
          outcome: "failed",
          reason: `pass process ${endOf(child.process)} between passes`,
        };
        child = undefined;
      } else {
        child ??= spawnPassChild(command, env);
        result = await runPass(child, config, signal);
        if (!running(child.process)) child = undefined;
      }
      const durationMs = Math.round(performance.now() - started);
      const startedBy = wakeup === undefined ? {} : { woken };
      // A pass cut short by shutdown is neither a success nor a failure.
      if (signal?.aborted) break;
      status.passDeadlineAt = null;
      status.lastPassDurationMs = durationMs;
      if (result.outcome === "waiting") {
        const lastAt = now().toISOString();
        status.waiting = { since: status.waiting?.since ?? lastAt, lastAt };
        status.consecutiveFailures = 0;
        if (Date.parse(lastAt) >= waitingLogDue) {
          waitingLogDue = Date.parse(lastAt) + WAITING_LOG_EVERY_MS;
          logger.warn(`${name} is ${WAITING_REASON}`, {
            since: status.waiting.since,
          });
        }
        await writeStatus(config.statusFile, status, logger);
        await sleep(Math.min(config.intervalMs, WAITING_RETRY_MS), signal);
        continue;
      }
      status.waiting = null;
      waitingLogDue = 0;
      status.passes += 1;
      // Said only by a pass that left work for the next one.
      const more =
        (result.outcome === "succeeded" || result.outcome === "degraded") &&
        result.more;
      const left = more ? { more: true } : {};
      if (result.outcome === "succeeded") {
        status.lastSuccessAt = now().toISOString();
        status.consecutiveFailures = 0;
        logger.info(`${name} pass completed`, {
          duration_ms: durationMs,
          ...startedBy,
          ...left,
        });
      } else if (result.outcome === "degraded") {
        status.lastDegradedAt = now().toISOString();
        status.consecutiveFailures = 0;
        logger.warn(`${name} pass completed degraded`, {
          duration_ms: durationMs,
          ...startedBy,
          ...left,
        });
      } else if (result.outcome === "skipped") {
        status.lastSkippedAt = now().toISOString();
        logger.warn(`${name} pass skipped; another pass holds the lock`, {
          duration_ms: durationMs,
        });
      } else {
        status.lastFailureAt = now().toISOString();
        status.lastFailureReason = result.reason;
        status.consecutiveFailures += 1;
        logger.error(`${name} pass failed`, {
          consecutive_failures: status.consecutiveFailures,
          duration_ms: durationMs,
          reason: result.reason,
        });
      }
      await writeStatus(config.statusFile, status, logger);
      if (status.consecutiveFailures >= config.maxConsecutiveFailures) {
        logger.error(`${name} giving up after consecutive failed passes`, {
          consecutive_failures: status.consecutiveFailures,
        });
        return 1;
      }
      // After a failure the interval holds, so a burst of wakes cannot run
      // the failures out within a second and restart the process.
      if (wakeup === undefined || result.outcome === "failed") {
        await sleep(config.intervalMs, signal);
        woken = false;
      } else {
        // Work the pass left is a wake that came while it ran: the next
        // pass starts as it would for one.
        if (more) wakeup.wake();
        woken = await wakeup.wait(config.intervalMs, signal);
      }
    }
    return 0;
  } finally {
    if (child !== undefined) await retire(child.process, config);
  }
}

/**
 * Wakes the pass loop between passes. A wake that comes while a pass runs
 * gets one more pass once it ends; wakes close together, within
 * `coalesceMs`, are one pass.
 */
export class PassWakeup {
  readonly #coalesceMs: number;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  #pending = false;
  #woken: (() => void) | undefined;
  #closed = false;

  constructor(coalesceMs = 100) {
    this.#coalesceMs = coalesceMs;
  }

  /** `afterMs`: for work that becomes visible a little after the notice. */
  wake(afterMs = 0): void {
    if (this.#closed) return;
    if (afterMs > 0) {
      const timer = setTimeout(() => {
        this.#timers.delete(timer);
        this.wake();
      }, afterMs);
      this.#timers.add(timer);
      return;
    }
    this.#pending = true;
    this.#woken?.();
  }

  /** A pass is starting: the wakes so far are answered by it. */
  taken(): void {
    this.#pending = false;
  }

  /**
   * Resolves after `ms`, on `signal`, or `coalesceMs` after a wake; true
   * for a wake.
   */
  wait(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(false);
      let gathering: ReturnType<typeof setTimeout> | undefined;
      const done = (woken: boolean) => {
        clearTimeout(timer);
        clearTimeout(gathering);
        signal?.removeEventListener("abort", elapsed);
        this.#woken = undefined;
        resolve(woken);
      };
      const elapsed = () => done(false);
      const timer = setTimeout(elapsed, ms);
      this.#woken = () => {
        gathering ??= setTimeout(() => done(true), this.#coalesceMs);
      };
      signal?.addEventListener("abort", elapsed, { once: true });
      if (this.#pending) this.#woken();
    });
  }

  close(): void {
    this.#closed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
  }
}

type PassChild = {
  process: Bun.Subprocess;
  /**
   * Who hears the pass now running end: its answer, or the child's exit.
   * One exit reaction per child, not per pass, so a long-lived child does
   * not pile them up.
   */
  listen(listener: PassListener | undefined): void;
  /** Set once the child answered a pass: from then on it is serving. */
  serving: boolean;
};

type PassListener = (event: { message: unknown } | "exited") => void;

function spawnPassChild(
  command: readonly string[],
  env: Record<string, string | undefined> | undefined,
): PassChild {
  let listener: PassListener | undefined;
  const child = Bun.spawn([...command], {
    ...(env === undefined ? {} : { env }),
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    serialization: "json",
    ipc: (message) => listener?.({ message }),
  });
  void child.exited.then(() => listener?.("exited"));
  return {
    process: child,
    listen: (next) => {
      listener = next;
    },
    serving: false,
  };
}

async function runPass(
  passChild: PassChild,
  config: PassLoopConfig,
  signal: AbortSignal | undefined,
): Promise<PassOutcome> {
  const child = passChild.process;
  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    child.kill("SIGTERM");
    killTimer ??= setTimeout(() => child.kill("SIGKILL"), config.killGraceMs);
  };
  const deadline = setTimeout(() => {
    timedOut = true;
    stop();
  }, config.passTimeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  const ended = new Promise<{ message: unknown } | "exited">((resolve) => {
    passChild.listen(resolve);
    if (!running(child)) resolve("exited");
  });
  try {
    try {
      child.send(PASS_REQUEST);
    } catch {
      // Already gone: its exit below says how the pass went.
    }
    const event = await ended;
    if (event !== "exited" && !timedOut && !signal?.aborted) {
      passChild.serving = true;
      const code = answerCode(event.message);
      const more = (event.message as { more?: unknown } | null)?.more === true;
      if (code === 0) return { outcome: "succeeded", more };
      if (code === PASS_SKIPPED_EXIT) return { outcome: "skipped" };
      if (code === PASS_WAITING_EXIT) return { outcome: "waiting" };
      if (code === PASS_DEGRADED_EXIT) return { outcome: "degraded", more };
      // `servePasses` exits on any other outcome rather than answering; a
      // child that answers one anyway does not get the next pass.
      stop();
      await child.exited;
      return {
        outcome: "failed",
        reason:
          code === undefined
            ? "pass process sent an answer that is not an exit code"
            : `pass exited with code ${code}`,
      };
    }
    // Exited, or stopped after answering: wait for the exit either way, so
    // the next pass never overlaps this child.
    const code = await child.exited;
    if (timedOut) {
      return {
        outcome: "failed",
        reason: `pass did not finish within ${config.passTimeoutMs / 1000}s and was killed`,
      };
    }
    if (child.signalCode !== null) {
      return { outcome: "failed", reason: `pass ended by ${child.signalCode}` };
    }
    // A serving child answers every pass it completes; one that exits with
    // a completed pass's code instead may have ended before it ran this one.
    if (passChild.serving && event === "exited" && REUSABLE_EXITS.has(code)) {
      return {
        outcome: "failed",
        reason: `pass process exited with code ${code} without answering`,
      };
    }
    // An exit code says nothing of work left; the interval runs the next.
    if (code === 0) return { outcome: "succeeded", more: false };
    if (code === PASS_SKIPPED_EXIT) return { outcome: "skipped" };
    if (code === PASS_WAITING_EXIT) return { outcome: "waiting" };
    if (code === PASS_DEGRADED_EXIT)
      return { outcome: "degraded", more: false };
    return { outcome: "failed", reason: `pass exited with code ${code}` };
  } finally {
    passChild.listen(undefined);
    clearTimeout(deadline);
    clearTimeout(killTimer);
    signal?.removeEventListener("abort", stop);
  }
}

const PASS_REQUEST = { pass: true } as const;

/** What a child answers and stays for the next pass after; any other ends it. */
const REUSABLE_EXITS: ReadonlySet<number> = new Set([
  0,
  PASS_SKIPPED_EXIT,
  PASS_DEGRADED_EXIT,
  PASS_WAITING_EXIT,
]);

function answerCode(message: unknown): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const { code } = message as { code?: unknown };
  return Number.isInteger(code) ? (code as number) : undefined;
}

function running(child: Bun.Subprocess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

function endOf(child: Bun.Subprocess): string {
  return child.signalCode === null
    ? `exited with code ${child.exitCode}`
    : `ended by ${child.signalCode}`;
}

// The loop is ending with an idle child; it ends the same way a pass is stopped.
async function retire(
  child: Bun.Subprocess,
  config: PassLoopConfig,
): Promise<void> {
  if (!running(child)) return;
  child.kill("SIGTERM");
  const killTimer = setTimeout(() => child.kill("SIGKILL"), config.killGraceMs);
  await child.exited;
  clearTimeout(killTimer);
}

/**
 * The child side (`main.ts <role> --serve`): one pass per request from
 * `runPassLoop`, answered with its exit code. A pass that fails, or that a
 * stop signal reached, ends the process with that code instead, so a pass
 * that went wrong leaves no state behind for the next one. `stopsAtSafePoint`
 * roles get the pass a signal that SIGTERM or SIGINT aborts, and a second
 * signal ends the process; the others keep the default, ending at once.
 * `beforeExit` is waited for wherever this ends the process: it must end
 * soon and never throw.
 */
export function servePasses(
  pass: (stop: AbortSignal | undefined) => Promise<PassAnswer>,
  options: { stopsAtSafePoint: boolean; beforeExit?: () => Promise<void> },
): void {
  const leave = async (code: number): Promise<never> => {
    await options.beforeExit?.();
    process.exit(code);
  };
  const send = process.send?.bind(process);
  if (send === undefined) {
    throw new Error("--serve runs under the pass loop only: no IPC channel");
  }
  let current: AbortController | undefined;
  let stopping = false;
  if (options.stopsAtSafePoint) {
    onStopSignals(
      (name) => {
        stopping = true;
        if (current === undefined) void leave(0);
        else
          current.abort(new Error(`${name} received; the pass stopped early`));
      },
      { once: true },
    );
  }
  process.on("message", async () => {
    // On its way out: the loop reads the exit, not an answer.
    if (stopping) return;
    current = options.stopsAtSafePoint ? new AbortController() : undefined;
    let answer: PassAnswer;
    try {
      answer = await pass(current?.signal);
    } catch (error) {
      reportFailure(error);
      answer = { code: 1 };
    }
    current = undefined;
    const { code } = answer;
    if (stopping || !REUSABLE_EXITS.has(code)) await leave(code);
    send(answer);
  });
  // The loop is gone; nothing will ask for another pass.
  process.on("disconnect", () => void leave(0));
}

// Written aside and renamed, so the healthcheck never reads half a file.
async function writeStatus(
  path: string,
  status: PassStatus,
  logger: PassLoopLogger,
): Promise<void> {
  const staging = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(staging, `${JSON.stringify(status)}\n`);
    await rename(staging, path);
  } catch (error) {
    // No crash: a status that stops updating already fails the healthcheck.
    logger.error("Pass status file could not be written", {
      error,
      path,
    });
  }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
  });
}
