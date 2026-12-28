import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REMOVED_TIMER_SETTINGS } from "@werft-ai/contracts/settings";
import {
  MemoryLogSink,
  REDACTED,
  StructuredLogger,
} from "@werft-ai/observability";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import { checkHealth, judgeHealth, readStatus } from "./health.ts";
import {
  PASS_DEGRADED_EXIT,
  PASS_LOOP_ROLES,
  PASS_SKIPPED_EXIT,
  PASS_WAITING_EXIT,
  type PassLoopConfig,
  type PassStatus,
  PassWakeup,
  passLoopConfigFromEnv,
  runPassLoop,
} from "./loop.ts";

const RECONCILER = PASS_LOOP_ROLES.reconciler;
const SCHEDULER = PASS_LOOP_ROLES.scheduler;

const bun = (script: string) => [process.execPath, "-e", script];
const HANGS = bun("await Bun.sleep(60_000)");
const IGNORES_SIGTERM = bun(
  "process.on('SIGTERM', () => {}); await Bun.sleep(60_000)",
);
const SUCCEEDS = bun("process.exit(0)");
const FAILS = bun("process.exit(3)");
const SKIPS = bun(`process.exit(${PASS_SKIPPED_EXIT})`);
const DEGRADES = bun(`process.exit(${PASS_DEGRADED_EXIT})`);
/** Exits with `codes[n]` on its nth run, counted in `file`; 0 past the end. */
const exitsInTurn = (file: string, codes: readonly number[]) =>
  bun(
    `const f = ${JSON.stringify(file)}; const n = Number(await Bun.file(f).text().catch(() => "0")); await Bun.write(f, String(n + 1)); process.exit(${JSON.stringify(codes)}[n] ?? 0)`,
  );

describe("pass loop", () => {
  let dir: string;
  let config: PassLoopConfig;
  let sink: MemoryLogSink;
  let logger: StructuredLogger;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pass-loop-"));
    config = {
      intervalMs: 10,
      // Room for a loaded machine to start bun; the hang tests cut it.
      passTimeoutMs: 10_000,
      killGraceMs: 300,
      maxConsecutiveFailures: 2,
      statusFile: join(dir, "status.json"),
    };
    sink = new MemoryLogSink();
    logger = new StructuredLogger({ sinks: [sink] });
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  const messages = () => sink.records.map((record) => record.message);

  test("a pass that hangs is killed at its deadline, counted as failed, and ends the loop once failures run out", async () => {
    const started = performance.now();
    const code = await runPassLoop({
      name: "Test",
      command: HANGS,
      config: { ...config, passTimeoutMs: 300 },
      logger,
    });
    const elapsed = performance.now() - started;

    expect(code).toBe(1);
    // Two passes, each cut at its 300ms deadline rather than left to sleep.
    expect(elapsed).toBeLessThan(5_000);
    const status = await readStatus(config.statusFile);
    expect(status).toMatchObject({
      passes: 2,
      consecutiveFailures: 2,
      lastSuccessAt: null,
      lastFailureReason: "pass did not finish within 0.3s and was killed",
    });
    expect(messages()).toEqual([
      "Test pass failed",
      "Test pass failed",
      "Test giving up after consecutive failed passes",
    ]);
    // A loop that never finished a pass is not healthy.
    expect(judgeHealth(status, new Date(), 60_000).healthy).toBe(false);
  }, 30_000);

  test("a pass that ignores SIGTERM is killed after the grace period", async () => {
    const started = performance.now();
    const code = await runPassLoop({
      name: "Test",
      command: IGNORES_SIGTERM,
      // Long enough for the child to install its handler before SIGTERM.
      config: {
        ...config,
        passTimeoutMs: 1_500,
        killGraceMs: 500,
        maxConsecutiveFailures: 1,
      },
      logger,
    });
    expect(code).toBe(1);
    // SIGTERM did nothing; the pass ended only when the grace ran out.
    expect(performance.now() - started).toBeGreaterThanOrEqual(1_950);
    expect(await readStatus(config.statusFile)).toMatchObject({
      passes: 1,
      lastFailureReason: "pass did not finish within 1.5s and was killed",
    });
  }, 30_000);

  test("a success resets the failure count and refreshes health; a stuck loop then goes stale", async () => {
    const controller = new AbortController();
    let passes = 0;
    const loop = runPassLoop({
      name: "Test",
      command: SUCCEEDS,
      config: { ...config, maxConsecutiveFailures: 1 },
      logger: {
        info(message, fields) {
          logger.info(message, fields);
          passes += 1;
          if (passes === 3) controller.abort();
        },
        warn: (message, fields) => logger.warn(message, fields),
        error: (message, fields) => logger.error(message, fields),
      },
      signal: controller.signal,
    });
    expect(await loop).toBe(0);
    const status = await readStatus(config.statusFile);
    expect(status).toMatchObject({
      passes: 3,
      consecutiveFailures: 0,
      lastFailureAt: null,
    });
    expect(status?.lastSuccessAt).not.toBeNull();
    const lastSuccess = Date.parse(status?.lastSuccessAt ?? "");
    expect(judgeHealth(status, new Date(lastSuccess + 1_000), 5_000)).toEqual({
      healthy: true,
      reason: "last successful pass 1s ago",
    });
    // No pass since: past the stale window the same status is unhealthy.
    expect(
      judgeHealth(status, new Date(lastSuccess + 6_000), 5_000).healthy,
    ).toBe(false);
  }, 30_000);

  test("every pass gets the loop's extra environment on top of its own", async () => {
    const controller = new AbortController();
    const code = await runPassLoop({
      name: "Test",
      command: bun(
        "process.exit(process.env.PASS_EXTRA === 'yes' && process.env.PATH ? 0 : 3)",
      ),
      env: { PASS_EXTRA: "yes" },
      config: { ...config, maxConsecutiveFailures: 1 },
      logger: {
        info: () => controller.abort(),
        warn: (message, fields) => logger.warn(message, fields),
        error: (message, fields) => logger.error(message, fields),
      },
      signal: controller.signal,
    });
    expect(code).toBe(0);
  }, 30_000);

  test("failures below the limit are retried on the next pass", async () => {
    const controller = new AbortController();
    let run = 0;
    const code = await runPassLoop({
      name: "Test",
      // Fail, fail, then succeed: the limit of three is never reached.
      command: bun(
        `const f = ${JSON.stringify(join(dir, "count"))}; const n = Number(await Bun.file(f).text().catch(() => "0")) + 1; await Bun.write(f, String(n)); process.exit(n < 3 ? 3 : 0)`,
      ),
      config: { ...config, maxConsecutiveFailures: 3 },
      logger: {
        info(message, fields) {
          logger.info(message, fields);
          controller.abort();
        },
        warn: (message, fields) => logger.warn(message, fields),
        error(message, fields) {
          logger.error(message, fields);
          run += 1;
        },
      },
      signal: controller.signal,
    });
    expect(code).toBe(0);
    expect(run).toBe(2);
    expect(messages()).toEqual([
      "Test pass failed",
      "Test pass failed",
      "Test pass completed",
    ]);
    expect(await readStatus(config.statusFile)).toMatchObject({
      consecutiveFailures: 0,
      lastFailureReason: "pass exited with code 3",
      passes: 3,
    });
  }, 30_000);

  test("a stop that arrives just before a pass starts does not start it", async () => {
    const controller = new AbortController();
    let clock = 0;
    const started = performance.now();
    const loop = runPassLoop({
      name: "Test",
      command: HANGS,
      config,
      logger,
      signal: controller.signal,
      // The first call stamps loopStartedAt; the second is the pass
      // deadline, taken after the loop's own stop check.
      now: () => {
        clock += 1;
        if (clock === 2) controller.abort();
        return new Date();
      },
    });
    expect(await loop).toBe(0);
    expect(performance.now() - started).toBeLessThan(config.passTimeoutMs);
    expect(await readStatus(config.statusFile)).toMatchObject({ passes: 0 });
  }, 30_000);

  test("shutdown stops a running pass without recording it either way", async () => {
    const controller = new AbortController();
    const loop = runPassLoop({
      name: "Test",
      command: HANGS,
      config,
      logger,
      signal: controller.signal,
    });
    await Bun.sleep(200);
    controller.abort();
    expect(await loop).toBe(0);
    expect(await readStatus(config.statusFile)).toMatchObject({
      passes: 0,
      lastFailureAt: null,
    });
    expect(messages()).toEqual([]);
  }, 30_000);

  test("a pass that hangs right after a success is unhealthy from its deadline on, not only once the success goes stale", async () => {
    const loop = runPassLoop({
      name: "Test",
      // Succeeds once, then hangs.
      command: bun(
        `const f = ${JSON.stringify(join(dir, "count"))}; const n = Number(await Bun.file(f).text().catch(() => "0")) + 1; await Bun.write(f, String(n)); if (n > 1) await Bun.sleep(60_000)`,
      ),
      config: {
        ...config,
        passTimeoutMs: 2_000,
        killGraceMs: 300,
        maxConsecutiveFailures: 1,
      },
      logger,
    });
    const hanging = await waitForStatus(
      (status) =>
        status.lastSuccessAt !== null && status.passDeadlineAt !== null,
    );
    const deadline = Date.parse(hanging.passDeadlineAt ?? "");
    const staleMs = 60_000;
    expect(
      judgeHealth(hanging, new Date(deadline - 1_000), staleMs).healthy,
    ).toBe(true);
    expect(judgeHealth(hanging, new Date(deadline + 1), staleMs)).toEqual({
      healthy: false,
      reason: `a pass has been running past its deadline of ${hanging.passDeadlineAt}`,
    });

    expect(await loop).toBe(1);
    // Killed and recorded: still unhealthy, with the last success fresh.
    const killed = await readStatus(config.statusFile);
    expect(killed?.passDeadlineAt).toBeNull();
    expect(judgeHealth(killed, new Date(), staleMs)).toEqual({
      healthy: false,
      reason:
        "1 failed pass(es) since the last completed one: pass did not finish within 2s and was killed",
    });
  }, 30_000);

  async function waitForStatus(
    ready: (status: PassStatus) => boolean,
  ): Promise<PassStatus> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const status = await readStatus(config.statusFile);
      if (status !== null && ready(status)) return status;
      await Bun.sleep(25);
    }
    throw new Error("status never reached the expected state");
  }

  test("a pass that exits non-zero is a failure with its exit code", async () => {
    const code = await runPassLoop({
      name: "Test",
      command: FAILS,
      config: { ...config, maxConsecutiveFailures: 1 },
      logger,
    });
    expect(code).toBe(1);
    expect(await readStatus(config.statusFile)).toMatchObject({
      lastFailureReason: "pass exited with code 3",
    });
  }, 30_000);

  test("the healthcheck reads the status file the loop writes", async () => {
    const environment = { RECONCILER_STATUS_FILE: config.statusFile };
    expect((await checkHealth(environment, RECONCILER)).healthy).toBe(false);
    const controller = new AbortController();
    await runPassLoop({
      name: "Test",
      command: SUCCEEDS,
      config,
      logger: {
        info: () => controller.abort(),
        warn: () => {},
        error: () => {},
      },
      signal: controller.signal,
    });
    expect((await checkHealth(environment, RECONCILER)).healthy).toBe(true);
    expect(
      (
        await checkHealth(
          environment,
          RECONCILER,
          new Date(Date.now() + (RECONCILER.healthStaleSec + 5) * 1_000),
        )
      ).healthy,
    ).toBe(false);
    // Another role's settings do not reach this file.
    expect(
      (
        await checkHealth(
          { SCHEDULER_STATUS_FILE: join(dir, "missing.json") },
          SCHEDULER,
        )
      ).healthy,
    ).toBe(false);
  }, 30_000);

  test("a skipped pass is neither a success nor a failure", async () => {
    const controller = new AbortController();
    let passes = 0;
    const code = await runPassLoop({
      name: "Test",
      command: SKIPS,
      config: { ...config, maxConsecutiveFailures: 1 },
      logger: {
        info: (message, fields) => logger.info(message, fields),
        warn(message, fields) {
          logger.warn(message, fields);
          passes += 1;
          if (passes === 3) controller.abort();
        },
        error: (message, fields) => logger.error(message, fields),
      },
      signal: controller.signal,
    });
    // Three skips and a failure limit of one: skips never count toward it.
    expect(code).toBe(0);
    const status = await readStatus(config.statusFile);
    expect(status).toMatchObject({
      passes: 3,
      consecutiveFailures: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
    });
    expect(status?.lastSkippedAt).not.toBeNull();
    expect(messages()).toEqual([
      "Test pass skipped; another pass holds the lock",
      "Test pass skipped; another pass holds the lock",
      "Test pass skipped; another pass holds the lock",
    ]);
    // A loop that only ever skips has done nothing, and is not healthy.
    expect(judgeHealth(status, new Date(), 60_000)).toEqual({
      healthy: false,
      reason: `no pass has completed since ${status?.loopStartedAt}`,
    });
  }, 30_000);
});

describe("pass loop: a serving child", () => {
  let dir: string;
  let sink: MemoryLogSink;
  let logger: StructuredLogger;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pass-loop-serve-"));
    sink = new MemoryLogSink();
    logger = new StructuredLogger({ sinks: [sink] });
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  const config = (overrides: Partial<PassLoopConfig> = {}): PassLoopConfig => ({
    intervalMs: 10,
    passTimeoutMs: 10_000,
    killGraceMs: 300,
    maxConsecutiveFailures: 2,
    statusFile: join(dir, "status.json"),
    ...overrides,
  });

  /**
   * A child serving passes through `servePasses`. `body` is the pass: it sees
   * `pass`, the loop-wide pass number counted in a file, and `stop`, and
   * returns the exit code, or the whole answer. Every child appends its pid
   * to `spawns`.
   */
  const serving = (body: string, stopsAtSafePoint = false, atExit = "") =>
    bun(`
      import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
      import { servePasses } from ${JSON.stringify(join(import.meta.dir, "loop.ts"))};
      const dir = ${JSON.stringify(dir)};
      appendFileSync(dir + "/spawns", process.pid + "\\n");
      servePasses(async (stop) => {
        const file = dir + "/count";
        const pass = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
        writeFileSync(file, String(pass + 1));
        const answered = await (async () => {
          ${body}
        })();
        return typeof answered === "number" ? { code: answered } : answered;
      }, {
        stopsAtSafePoint: ${stopsAtSafePoint},
        beforeExit: async () => { ${atExit} },
      });
    `);
  const spawns = async () =>
    (await Bun.file(join(dir, "spawns")).text()).trim().split("\n").map(Number);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = async (done: () => Promise<boolean>) => {
    const deadline = Date.now() + 10_000;
    while (!(await done())) {
      if (Date.now() > deadline) throw new Error("timed out waiting");
      await Bun.sleep(20);
    }
  };

  test("passes share one child until one fails; the next pass gets a fresh child", async () => {
    const code = await runPassLoop({
      name: "Test",
      command: serving(
        `return [0, ${PASS_SKIPPED_EXIT}, ${PASS_DEGRADED_EXIT}, 3][pass] ?? 4;`,
      ),
      config: config(),
      logger,
    });
    expect(code).toBe(1);
    expect(await readStatus(join(dir, "status.json"))).toMatchObject({
      passes: 5,
      consecutiveFailures: 2,
      lastFailureReason: "pass exited with code 4",
    });
    // Passes 0-3 in the first child, which exited with the failure; pass 4
    // in a second one.
    const pids = await spawns();
    expect(pids).toHaveLength(2);
    expect(pids.some(alive)).toBe(false);
  }, 30_000);

  test("a pass that throws exits 1 with the error on stderr as the log shows its text", async () => {
    const [fake] = fakeSecrets();
    const value = fake?.value ?? "";
    const child = Bun.spawn(
      serving(
        `throw Object.assign(
          new Error("refused " + ${JSON.stringify(value)} + " by the store"),
          { detail: ${JSON.stringify(value)} },
        );`,
      ),
      { stdout: "ignore", stderr: "pipe", ipc: () => {} },
    );
    child.send({ pass: true });
    const said = await new Response(child.stderr).text();
    expect(await child.exited).toBe(1);
    expect(said.includes(value)).toBe(false);
    expect(said).toContain(`refused ${REDACTED} by the store`);
  }, 30_000);

  test("a serving child that hangs is killed at the deadline and replaced", async () => {
    const code = await runPassLoop({
      name: "Test",
      command: serving("if (pass > 0) await Bun.sleep(60_000); return 0;"),
      config: config({ passTimeoutMs: 1_000 }),
      logger,
    });
    expect(code).toBe(1);
    expect(await readStatus(join(dir, "status.json"))).toMatchObject({
      passes: 3,
      lastFailureReason: "pass did not finish within 1s and was killed",
    });
    const pids = await spawns();
    expect(pids).toHaveLength(2);
    expect(pids.some(alive)).toBe(false);
  }, 30_000);

  test("a serving child that exits 0 instead of answering has not completed the pass", async () => {
    const code = await runPassLoop({
      name: "Test",
      // The second request finds the child on its way out, the way an idle
      // scheduler child ends on SIGTERM.
      command: serving("if (pass === 1) process.exit(0); return 0;"),
      config: config({ maxConsecutiveFailures: 1 }),
      logger,
    });
    expect(code).toBe(1);
    expect(await readStatus(join(dir, "status.json"))).toMatchObject({
      passes: 2,
      lastSuccessAt: expect.any(String),
      lastFailureReason: "pass process exited with code 0 without answering",
    });
  }, 30_000);

  test("a child that dies between passes is a failed pass", async () => {
    const code = await runPassLoop({
      name: "Test",
      command: serving("setTimeout(() => process.exit(9), 50); return 0;"),
      // Room for the child to die before the next pass asks it for one.
      config: config({ intervalMs: 500, maxConsecutiveFailures: 1 }),
      logger,
    });
    expect(code).toBe(1);
    expect(await readStatus(join(dir, "status.json"))).toMatchObject({
      passes: 2,
      lastSuccessAt: expect.any(String),
      lastFailureReason: "pass process exited with code 9 between passes",
    });
    expect(await spawns()).toHaveLength(1);
  }, 30_000);

  test("shutdown reaches a running pass at its safe point, then ends the child", async () => {
    const controller = new AbortController();
    const loop = runPassLoop({
      name: "Test",
      command: serving(
        `if (pass === 0) return 0;
         writeFileSync(dir + "/waiting", "");
         await new Promise((resolve) => stop.addEventListener("abort", resolve));
         writeFileSync(dir + "/stopped", String(stop.reason?.message));
         return 0;`,
        true,
      ),
      config: config(),
      logger,
      signal: controller.signal,
    });
    await until(() => Bun.file(join(dir, "waiting")).exists());
    controller.abort();
    expect(await loop).toBe(0);
    expect(await Bun.file(join(dir, "stopped")).text()).toBe(
      "SIGTERM received; the pass stopped early",
    );
    const pids = await spawns();
    expect(pids).toHaveLength(1);
    expect(pids.some(alive)).toBe(false);
  }, 30_000);

  test("a child is let finish what it holds before it exits: after a failed pass, in one that was stopped, and idle", async () => {
    // Longer than a turn of the event loop, so it has to be waited for.
    const atExit =
      'await Bun.sleep(50); writeFileSync(dir + "/let-go", "done");';
    const letGo = async () => {
      const file = Bun.file(join(dir, "let-go"));
      const there = await file.exists();
      await rm(join(dir, "let-go"), { force: true });
      return there;
    };
    expect(
      await runPassLoop({
        name: "Test",
        command: serving("return 3;", true, atExit),
        config: config({ maxConsecutiveFailures: 1 }),
        logger,
      }),
    ).toBe(1);
    expect(await letGo()).toBe(true);

    for (const body of [
      `writeFileSync(dir + "/waiting", "");
       await new Promise((resolve) => stop.addEventListener("abort", resolve));
       return 0;`,
      'setTimeout(() => writeFileSync(dir + "/waiting", ""), 20); return 0;',
    ]) {
      await rm(join(dir, "waiting"), { force: true });
      const controller = new AbortController();
      const loop = runPassLoop({
        name: "Test",
        command: serving(body, true, atExit),
        config: config({ intervalMs: 60_000 }),
        logger,
        signal: controller.signal,
      });
      await until(() => Bun.file(join(dir, "waiting")).exists());
      controller.abort();
      expect(await loop).toBe(0);
      expect(await letGo()).toBe(true);
    }
  }, 30_000);

  test("shutdown between passes ends the idle child", async () => {
    for (const stopsAtSafePoint of [false, true]) {
      await rm(join(dir, "spawns"), { force: true });
      await rm(join(dir, "status.json"), { force: true });
      const controller = new AbortController();
      const loop = runPassLoop({
        name: "Test",
        command: serving("return 0;", stopsAtSafePoint),
        config: config({ intervalMs: 60_000 }),
        logger,
        signal: controller.signal,
      });
      await until(
        async () =>
          ((await readStatus(join(dir, "status.json")))?.passes ?? 0) >= 1,
      );
      controller.abort();
      expect(await loop).toBe(0);
      const pids = await spawns();
      expect(pids).toHaveLength(1);
      expect(pids.some(alive), String(stopsAtSafePoint)).toBe(false);
    }
  }, 30_000);

  /** The loop's line for each completed pass: how it ended and what started it. */
  const completions = () =>
    sink.records
      .filter((record) => record.message.startsWith("Test pass completed"))
      .map(({ message, fields }) => ({
        message,
        more: fields?.more,
        woken: fields?.woken,
      }));

  test("a pass that answers more is followed by the next at once, clean or degraded; one that does not waits out the interval", async () => {
    const controller = new AbortController();
    const started = performance.now();
    const loop = runPassLoop({
      name: "Test",
      command: serving(
        `return [{ code: 0, more: true }, { code: ${PASS_DEGRADED_EXIT}, more: true }, { code: 0, more: false }][pass] ?? { code: 0 };`,
      ),
      // Only work a pass left starts the passes after the first.
      config: config({ intervalMs: 60_000 }),
      logger,
      signal: controller.signal,
      wakeup: new PassWakeup(10),
    });
    await until(async () => completions().length === 3);
    const took = performance.now() - started;
    // The third left nothing: the loop waits for the minute's interval.
    await Bun.sleep(1_000);
    controller.abort();
    expect(await loop).toBe(0);

    expect(completions()).toEqual([
      { message: "Test pass completed", more: true, woken: false },
      { message: "Test pass completed degraded", more: true, woken: true },
      { message: "Test pass completed", more: undefined, woken: true },
    ]);
    // Bun's start-up and three passes, not two intervals of a minute.
    expect(took).toBeLessThan(10_000);
    // One child served all three.
    expect(await spawns()).toHaveLength(1);
  }, 30_000);

  test("a failed pass that says more still waits out the interval", async () => {
    const started = performance.now();
    const code = await runPassLoop({
      name: "Test",
      // An answer the loop takes for a failure, whatever else it says.
      command: serving("return { code: 3, more: true };"),
      config: config({ intervalMs: 1_000 }),
      logger,
      wakeup: new PassWakeup(10),
    });
    expect(code).toBe(1);
    // Two failures end the loop: one interval in between.
    expect(performance.now() - started).toBeGreaterThanOrEqual(1_000);
    expect(completions()).toEqual([]);
  }, 30_000);
});

describe("pass loop: degraded passes", () => {
  let dir: string;
  let sink: MemoryLogSink;
  let logger: StructuredLogger;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pass-loop-degraded-"));
    sink = new MemoryLogSink();
    logger = new StructuredLogger({ sinks: [sink] });
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  const config = (maxConsecutiveFailures: number): PassLoopConfig => ({
    intervalMs: 10,
    passTimeoutMs: 10_000,
    killGraceMs: 300,
    maxConsecutiveFailures,
    statusFile: join(dir, "status.json"),
  });
  const messages = () => sink.records.map((record) => record.message);

  /** Runs until `passes` passes have logged, then stops the loop. */
  function runFor(
    command: readonly string[],
    maxConsecutiveFailures: number,
    passes: number,
    timers: Partial<PassLoopConfig> = {},
  ): Promise<number> {
    const controller = new AbortController();
    const count = () => {
      if (
        sink.records.filter((r) => r.message.includes(" pass ")).length >=
        passes
      ) {
        controller.abort();
      }
    };
    return runPassLoop({
      name: "Test",
      command,
      config: { ...config(maxConsecutiveFailures), ...timers },
      logger: {
        info(message, fields) {
          logger.info(message, fields);
          count();
        },
        warn(message, fields) {
          logger.warn(message, fields);
          count();
        },
        error(message, fields) {
          logger.error(message, fields);
          count();
        },
      },
      signal: controller.signal,
    });
  }

  test("degraded passes never add up to giving up, and keep the loop healthy while saying so", async () => {
    // Five degraded passes against a failure limit of one.
    expect(await runFor(DEGRADES, 1, 5)).toBe(0);
    const status = await readStatus(join(dir, "status.json"));
    expect(status).toMatchObject({
      passes: 5,
      consecutiveFailures: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
    });
    expect(messages()).toEqual(Array(5).fill("Test pass completed degraded"));
    const lastDegraded = Date.parse(status?.lastDegradedAt ?? "");
    expect(judgeHealth(status, new Date(lastDegraded + 1_000), 5_000)).toEqual({
      healthy: true,
      reason: "last pass 1s ago completed degraded",
    });
    // Degraded passes that stopped coming go stale like successes do.
    expect(judgeHealth(status, new Date(lastDegraded + 6_000), 5_000)).toEqual({
      healthy: false,
      reason: "last pass 6s ago completed degraded",
    });
  }, 30_000);

  test("a degraded pass ends a run of failures", async () => {
    // With a limit of three, fail-fail-degraded-fail-fail never reaches it;
    // without the reset the fourth pass would be the third failure in a row.
    const command = exitsInTurn(join(dir, "count"), [
      3,
      3,
      PASS_DEGRADED_EXIT,
      3,
      3,
      PASS_DEGRADED_EXIT,
    ]);
    expect(await runFor(command, 3, 6)).toBe(0);
    expect(messages()).toEqual([
      "Test pass failed",
      "Test pass failed",
      "Test pass completed degraded",
      "Test pass failed",
      "Test pass failed",
      "Test pass completed degraded",
    ]);
    expect(await readStatus(join(dir, "status.json"))).toMatchObject({
      consecutiveFailures: 0,
      lastSuccessAt: null,
      lastFailureReason: "pass exited with code 3",
    });
  }, 30_000);

  test("lastSuccessAt means a clean pass only; health reports whichever came last", async () => {
    const command = exitsInTurn(join(dir, "count"), [0, PASS_DEGRADED_EXIT]);
    expect(await runFor(command, 1, 2)).toBe(0);
    const status = await readStatus(join(dir, "status.json"));
    const success = Date.parse(status?.lastSuccessAt ?? "");
    const degraded = Date.parse(status?.lastDegradedAt ?? "");
    expect(degraded).toBeGreaterThanOrEqual(success);
    expect(judgeHealth(status, new Date(degraded), 60_000)).toEqual({
      healthy: true,
      reason: "last pass 0s ago completed degraded",
    });
    // A clean pass after it is reported as one.
    const clean = {
      ...status,
      lastSuccessAt: new Date(degraded + 1).toISOString(),
    } as PassStatus;
    expect(judgeHealth(clean, new Date(degraded + 1), 60_000)).toEqual({
      healthy: true,
      reason: "last successful pass 0s ago",
    });
  }, 30_000);

  test("a wait for the API ends soon after the API is done, not an interval later", async () => {
    const command = exitsInTurn(join(dir, "count"), [
      PASS_WAITING_EXIT,
      PASS_WAITING_EXIT,
      0,
    ]);
    expect(await runFor(command, 1, 1, { intervalMs: 600_000 })).toBe(0);
    expect(messages()).toContain("Test pass completed");
  }, 30_000);

  test("passes that wait for the API never add up to giving up, and say why once", async () => {
    const codes = [3, ...Array(4).fill(PASS_WAITING_EXIT), 3, 0];
    // The limit is two failures in a row: the wait between them ends the row.
    expect(await runFor(exitsInTurn(join(dir, "count"), codes), 2, 3)).toBe(0);
    expect(messages()).toEqual([
      "Test pass failed",
      expect.stringContaining("Test is waiting for the api"),
      "Test pass failed",
      "Test pass completed",
    ]);
    expect(await readStatus(join(dir, "status.json"))).toMatchObject({
      waiting: null,
      passes: 3,
      consecutiveFailures: 0,
    });
  }, 30_000);

  test("a loop whose passes wait is not healthy and says why, and is alive as long as it goes on asking", () => {
    const at = Date.parse("2026-12-25T00:00:00.000Z");
    const iso = (ms: number) => new Date(at + ms).toISOString();
    // It had worked before: the database was put back under it.
    const waiting: PassStatus = {
      loopStartedAt: iso(-60_000),
      passes: 3,
      lastSuccessAt: iso(-10_000),
      lastFailureAt: null,
      lastFailureReason: null,
      lastSkippedAt: null,
      lastDegradedAt: null,
      waiting: { since: iso(-5_000), lastAt: iso(0) },
      lastPassDurationMs: 10,
      consecutiveFailures: 0,
      passDeadlineAt: null,
    };
    const judged = (after: number, asked?: "alive") =>
      judgeHealth(waiting, new Date(at + after), 60_000, asked);
    expect(judged(1_000)).toEqual({
      healthy: false,
      reason: `waiting for the api to carry out the recorded deletions on this database; its log says how far it is, since ${iso(-5_000)}`,
    });
    expect(judged(1_000, "alive").healthy).toBe(true);
    expect(judged(61_000, "alive").healthy).toBe(false);
    // Nothing else is let through: a failing loop is not alive either.
    expect(
      judgeHealth(
        { ...waiting, waiting: null, consecutiveFailures: 1 },
        new Date(at),
        60_000,
        "alive",
      ).healthy,
    ).toBe(false);
  });

  test("a failure or a pass past its deadline after a degraded pass is unhealthy", () => {
    const at = Date.parse("2026-09-24T00:00:00.000Z");
    const degraded: PassStatus = {
      loopStartedAt: new Date(at - 60_000).toISOString(),
      passes: 3,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastFailureReason: null,
      lastSkippedAt: null,
      lastDegradedAt: new Date(at).toISOString(),
      waiting: null,
      lastPassDurationMs: 10,
      consecutiveFailures: 0,
      passDeadlineAt: null,
    };
    expect(judgeHealth(degraded, new Date(at + 1_000), 60_000).healthy).toBe(
      true,
    );
    expect(
      judgeHealth(
        {
          ...degraded,
          consecutiveFailures: 1,
          lastFailureAt: new Date(at + 5_000).toISOString(),
          lastFailureReason: "pass exited with code 1",
        },
        new Date(at + 6_000),
        60_000,
      ),
    ).toEqual({
      healthy: false,
      reason:
        "1 failed pass(es) since the last completed one: pass exited with code 1",
    });
    const deadline = new Date(at + 5_000).toISOString();
    expect(
      judgeHealth(
        { ...degraded, passDeadlineAt: deadline },
        new Date(at + 6_000),
        60_000,
      ),
    ).toEqual({
      healthy: false,
      reason: `a pass has been running past its deadline of ${deadline}`,
    });
  });
});

describe("pass loop configuration", () => {
  test("uses the reconciler defaults", () => {
    expect(passLoopConfigFromEnv({}, RECONCILER)).toEqual({
      intervalMs: 10_000,
      passTimeoutMs: 60_000,
      killGraceMs: 10_000,
      maxConsecutiveFailures: 3,
      statusFile: "/tmp/reconciler-status.json",
    });
  });

  test("defaults: the scheduler's", () => {
    expect(passLoopConfigFromEnv({}, SCHEDULER)).toEqual({
      intervalMs: 5_000,
      passTimeoutMs: 180_000,
      killGraceMs: 30_000,
      maxConsecutiveFailures: 3,
      statusFile: "/tmp/scheduler-status.json",
    });
  });

  test("defaults: the slack role's", () => {
    expect(passLoopConfigFromEnv({}, PASS_LOOP_ROLES.slack)).toEqual({
      intervalMs: 10_000,
      passTimeoutMs: 60_000,
      killGraceMs: 10_000,
      maxConsecutiveFailures: 3,
      statusFile: "/tmp/slack-status.json",
    });
  });

  test("reads only the status file from the environment, each role its own", () => {
    const set = Object.fromEntries(
      REMOVED_TIMER_SETTINGS.map((name) => [name, "0"]),
    );
    const environment = {
      ...set,
      SCHEDULER_STATUS_FILE: "/run/scheduler.json",
    };
    expect(passLoopConfigFromEnv(environment, RECONCILER)).toEqual(
      passLoopConfigFromEnv({}, RECONCILER),
    );
    expect(passLoopConfigFromEnv(environment, SCHEDULER)).toEqual({
      ...passLoopConfigFromEnv({}, SCHEDULER),
      statusFile: "/run/scheduler.json",
    });
  });

  test("every role's stale window outlasts a full pass plus the interval", () => {
    const windows = Object.entries(PASS_LOOP_ROLES).map(([name, role]) => [
      name,
      role.healthStaleSec,
      role.intervalSec + role.passTimeoutSec,
    ]);
    expect(windows).toEqual([
      ["reconciler", 90, 70],
      ["scheduler", 200, 185],
      ["slack", 90, 70],
    ]);
    for (const [name, stale, pass] of windows) {
      expect(stale, String(name)).toBeGreaterThan(Number(pass));
    }
  });
});

describe("pass loop wakeup", () => {
  let dir: string;
  let config: PassLoopConfig;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pass-wake-"));
    config = {
      // Only a wake starts the passes after the first within a test.
      intervalMs: 60_000,
      passTimeoutMs: 10_000,
      killGraceMs: 300,
      maxConsecutiveFailures: 3,
      statusFile: join(dir, "status.json"),
    };
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  /** A loop over `command` whose completed passes are counted. */
  function looping(
    command: string[],
    wakeup: PassWakeup,
    overrides: Partial<PassLoopConfig> = {},
  ) {
    const controller = new AbortController();
    const ends: number[] = [];
    let failures = 0;
    const loop = runPassLoop({
      name: "Test",
      command,
      config: { ...config, ...overrides },
      logger: {
        info: () => ends.push(performance.now()),
        warn: () => {},
        error: (message) => {
          if (message === "Test pass failed") failures += 1;
        },
      },
      signal: controller.signal,
      wakeup,
    });
    return {
      ends,
      failures: () => failures,
      stop: async () => {
        controller.abort();
        return loop;
      },
      loop,
    };
  }

  async function until(check: () => boolean, withinMs = 10_000) {
    const deadline = performance.now() + withinMs;
    while (!check()) {
      if (performance.now() > deadline) throw new Error("never happened");
      await Bun.sleep(5);
    }
  }

  test("a wake starts a pass at once, not at the interval", async () => {
    const wakeup = new PassWakeup(10);
    const run = looping(SUCCEEDS, wakeup);
    await until(() => run.ends.length === 1);
    const woken = performance.now();
    wakeup.wake();
    await until(() => run.ends.length === 2);
    // Bun's start-up, not the minute's interval.
    expect((run.ends[1] ?? 0) - woken).toBeLessThan(5_000);
    expect(await run.stop()).toBe(0);
  }, 30_000);

  test("wakes spread over several ticks within the default gathering end one wait, a gathering after the first", async () => {
    const wakeup = new PassWakeup();
    const first = performance.now();
    let endedAt = 0;
    const waited = wakeup.wait(60_000, undefined).then((woken) => {
      endedAt = performance.now();
      return woken;
    });
    wakeup.wake();
    for (let i = 0; i < 3; i += 1) {
      await Bun.sleep(20);
      wakeup.wake();
    }
    expect(await waited).toBe(true);
    // Timers never fire early: without the gathering the first wake alone
    // would have ended the wait within a tick, and each later one would be
    // a pass of its own.
    expect(endedAt - first).toBeGreaterThanOrEqual(95);
  });

  test("a pass a wake started is logged as woken; one the interval started is not", async () => {
    const wakeup = new PassWakeup(10);
    const controller = new AbortController();
    const woken: unknown[] = [];
    const loop = runPassLoop({
      name: "Test",
      command: SUCCEEDS,
      config: { ...config, intervalMs: 60_000 },
      logger: {
        info: (message, fields) => {
          if (message === "Test pass completed") woken.push(fields?.woken);
        },
        warn: () => {},
        error: () => {},
      },
      signal: controller.signal,
      wakeup,
    });
    await until(() => woken.length === 1);
    wakeup.wake();
    await until(() => woken.length === 2);
    controller.abort();
    expect(await loop).toBe(0);
    expect(woken).toEqual([false, true]);
  }, 30_000);

  test("a burst of wakes is one pass", async () => {
    const wakeup = new PassWakeup(50);
    const run = looping(SUCCEEDS, wakeup);
    await until(() => run.ends.length === 1);
    for (let i = 0; i < 50; i += 1) wakeup.wake();
    await until(() => run.ends.length === 2);
    await Bun.sleep(1_000);
    expect(run.ends).toHaveLength(2);
    expect(await run.stop()).toBe(0);
  }, 30_000);

  test("wakes while a pass runs get one more pass once it ends, not one each", async () => {
    const wakeup = new PassWakeup(10);
    const run = looping(bun("await Bun.sleep(500)"), wakeup);
    await Bun.sleep(100);
    // The first pass is running.
    expect(run.ends).toHaveLength(0);
    for (let i = 0; i < 10; i += 1) wakeup.wake();
    await until(() => run.ends.length === 2);
    await Bun.sleep(1_500);
    expect(run.ends).toHaveLength(2);
    expect(await run.stop()).toBe(0);
  }, 30_000);

  test("a lost wake costs only the interval: passes go on without one", async () => {
    const run = looping(SUCCEEDS, new PassWakeup(10), { intervalMs: 10 });
    await until(() => run.ends.length >= 3);
    expect(await run.stop()).toBe(0);
  }, 30_000);

  test("a wake after a failed pass waits out the interval", async () => {
    const wakeup = new PassWakeup(10);
    const started = performance.now();
    const run = looping(FAILS, wakeup, { intervalMs: 1_000 });
    const waking = setInterval(() => wakeup.wake(), 20);
    try {
      // Three failures in a row end the loop: two intervals in between.
      expect(await run.loop).toBe(1);
    } finally {
      clearInterval(waking);
    }
    expect(run.failures()).toBe(3);
    expect(performance.now() - started).toBeGreaterThanOrEqual(2_000);
  }, 30_000);

  test("a delayed wake comes after its delay, and close drops it", async () => {
    const wakeup = new PassWakeup(0);
    const waited = wakeup.wait(60_000, undefined);
    const started = performance.now();
    wakeup.wake(200);
    await waited;
    expect(performance.now() - started).toBeGreaterThanOrEqual(190);

    wakeup.taken();
    wakeup.wake(50);
    wakeup.close();
    const controller = new AbortController();
    let ended = false;
    const after = wakeup.wait(60_000, controller.signal).then(() => {
      ended = true;
    });
    await Bun.sleep(150);
    // Past the delay and still waiting: the delayed wake was dropped.
    expect(ended).toBe(false);
    controller.abort();
    await after;
  });
});
