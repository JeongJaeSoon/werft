import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentRun,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import { isolatedGit } from "@werft-ai/testkit/git";

import type { CaptureRefusal, WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { HOME_ROOM_BYTES } from "./home-room.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { scriptedRuntime, startScripted } from "./testing/scripted-engine.ts";
import { resultMessage } from "./testing/sdk-messages.ts";
import {
  OUTSIDE_TURN_CHECKPOINT,
  type OutsideTurnCheckpoint,
  type RuntimeRegistry,
  WorkerHost,
  type WorkerLogger,
} from "./worker-host.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
} from "./workspace-capture.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 200,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

function backgroundTasks(...ids: string[]): EngineMessage {
  return {
    type: "system",
    subtype: "background_tasks_changed",
    tasks: ids.map((id) => ({ task_id: id, task_type: "local_bash" })),
  };
}

type Capture = { status: string; kind: string };

/**
 * A port that names its refusals the way SessionCheckpoints does. Each entry
 * of `failures` fails one ready capture, in order.
 */
function namingPort(
  gateway: FakeWorkerGateway,
  failures: CaptureRefusal[] = [],
  everyTime?: CaptureRefusal,
  captureMs = 0,
) {
  const captures: Capture[] = [];
  const refusals: string[] = [];
  const port: WorkerCheckpointPort = {
    restorePlan: async () => ({ mode: "new" }),
    capture: async (preparation, context) => {
      captures.push({
        status: preparation.status,
        kind: context.captureKind ?? "turn_end",
      });
      if (preparation.status !== "ready") {
        context.refused?.({
          reason: preparation.reason,
          infrastructure: false,
        });
        return null;
      }
      const failure = everyTime ?? failures.shift();
      if (failure !== undefined) {
        context.refused?.(failure);
        return null;
      }
      if (captureMs > 0) await Bun.sleep(captureMs);
      const revision = (gateway.checkpointRevision ?? -1) + 1;
      return {
        revision,
        manifest_ref: `checkpoints/${revision}.json`,
        manifest_sha256: "a".repeat(64),
      };
    },
    finalizeRefused: async (detail) => {
      refusals.push(detail);
    },
  };
  return { captures, port, refusals };
}

/**
 * A run whose engine can be told to stop its background tasks, `subagents` of
 * them no process.
 */
function withTaskStop(
  told: (which: "shells" | "subagents") => void,
  subagents = 0,
): (run: AgentRun) => AgentRun {
  return (run) =>
    new Proxy(run, {
      get(target, key, receiver) {
        if (key === "stopShellTasks") return async () => told("shells");
        if (key === "stopSubagents") {
          return async () => {
            told("subagents");
            return subagents;
          };
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
}

/**
 * A run with one of the engine's own subagents alive from its first turn on:
 * no process, and it ends only when the engine is told to stop it.
 */
function withLiveSubagent(
  told: (which: "shells" | "subagents") => void,
): (run: AgentRun) => AgentRun {
  let alive = true;
  const rejected = {
    status: "rejected",
    reason: "background_writer",
    detail: "A subagent is running",
  } as const;
  return (run) =>
    new Proxy(run, {
      get(target, key, receiver) {
        if (key === "stopShellTasks") return async () => told("shells");
        if (key === "stopSubagents") {
          return async () => {
            told("subagents");
            const stopped = alive ? 1 : 0;
            alive = false;
            return stopped;
          };
        }
        if (alive && key === "backgroundTasks") {
          return () => [{ id: "helper", command: null }];
        }
        if (alive && key === "prepareCheckpoint") return async () => rejected;
        if (alive && key === "leaseCheckpoint") {
          return async () => ({ lease: null, preparation: rejected });
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
}

function harness(
  steps: ScriptedStep[],
  overrides: {
    captureMs?: number;
    engines?: EngineExitWatch;
    everyTime?: CaptureRefusal;
    failures?: CaptureRefusal[];
    gateway?: FakeWorkerGateway;
    homeRoom?: () => Promise<number>;
    outsideTurnCheckpoint?: Partial<OutsideTurnCheckpoint>;
    port?: (gateway: FakeWorkerGateway) => WorkerCheckpointPort;
    sealRoot?: string;
    sleep?: (ms: number) => Promise<void>;
    timeouts?: Partial<WorkerTimeouts>;
    wrapRun?: (run: AgentRun) => AgentRun;
  } = {},
) {
  const gateway = overrides.gateway ?? new FakeWorkerGateway();
  const runtime = scriptedRuntime(steps);
  const log: string[] = [];
  const entries: Array<{ event: string; fields?: Record<string, unknown> }> =
    [];
  const record = (event: string, fields?: Record<string, unknown>) => {
    log.push(event);
    entries.push(fields === undefined ? { event } : { event, fields });
  };
  const logger: WorkerLogger = { info: record, warn: record, error: record };
  const runtimes: RuntimeRegistry = {
    launcherFor: () => ({
      start: (launch) => {
        const run = startScripted(runtime, launch);
        return overrides.wrapRun?.(run) ?? run;
      },
    }),
  };
  const checkpoints = namingPort(
    gateway,
    overrides.failures,
    overrides.everyTime,
    overrides.captureMs,
  );
  const host = new WorkerHost({
    checkpoints: overrides.port?.(gateway) ?? checkpoints.port,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger,
    runtimes,
    timeouts: { ...timeouts, ...overrides.timeouts },
    // A disk taken up as it was left is never sealed.
    workspace:
      overrides.sealRoot === undefined
        ? noWorkspace
        : { ...noWorkspace, prepare: async () => "clone" as const },
    // Short everywhere: no test waits out a production grace.
    outsideTurnCheckpoint: {
      idleBackgroundGraceMs: 400,
      stopSignalWaitMs: 200,
      settleWaitMs: 200,
      retryBackoffMs: [5],
      retryHoldMs: 2_000,
      commitRetryMs: 200,
      idleRetryMs: [50],
      idleRetrySpread: 0,
      ...overrides.outsideTurnCheckpoint,
    },
    ...(overrides.engines === undefined ? {} : { engines: overrides.engines }),
    ...(overrides.homeRoom && { homeRoom: overrides.homeRoom }),
    ...(overrides.sleep === undefined ? {} : { sleep: overrides.sleep }),
    ...(overrides.sealRoot === undefined
      ? {}
      : { sealRoot: overrides.sealRoot }),
  });
  return { ...checkpoints, entries, gateway, host, log, runtime };
}

const INFRASTRUCTURE: CaptureRefusal = {
  reason: "publish_failed",
  infrastructure: true,
};
const REFUSED: CaptureRefusal = {
  reason: "publish_failed",
  infrastructure: false,
};

/** One turn that ends with a background task still running, which ends `afterMs` later. */
function backgroundTurn(afterMs: number): ScriptedStep[] {
  return [
    { type: "await-input" },
    { type: "emit", message: backgroundTasks("bash_1") },
    { type: "emit", message: resultMessage(SESSION_ID, 1) },
    { type: "delay", delayMs: afterMs },
    { type: "emit", message: backgroundTasks() },
    { type: "await-input" },
  ];
}

async function untilLogged(log: string[], event: string, times = 1) {
  while (log.filter((entry) => entry === event).length < times) {
    await Bun.sleep(2);
  }
}

const twoTurns: ScriptedStep[] = [
  { type: "await-input" },
  { type: "emit", message: resultMessage(SESSION_ID, 1) },
  { type: "await-input" },
  { type: "emit", message: resultMessage(SESSION_ID, 2) },
  { type: "await-input" },
];

describe("WorkerHost checkpoints outside a turn", () => {
  test("a turn that left background work running is checkpointed between turns once the work ends", async () => {
    const { captures, gateway, host } = harness(backgroundTurn(30), {
      timeouts: { idleTimeoutMs: 250 },
    });
    gateway.enqueue("run a build in the background");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    // The turn stays as it ended: completed, finalized without a checkpoint.
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(gateway.finalized.map((call) => call.checkpoint)).toEqual([null]);
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "between_turns" },
    ]);
    expect(
      gateway.checkpointCommits.map((commit) => [
        commit.turn_id,
        commit.checkpoint.revision,
      ]),
    ).toEqual([["1", 0]]);
    expect(gateway.checkpointRevision).toBe(0);
  });

  test("an idle exit waits while background work is within its grace, then captures and exits", async () => {
    const { captures, gateway, host, log } = harness(backgroundTurn(130));
    gateway.enqueue("run a build in the background");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(log).toContain("worker.idle.background_grace");
    expect(log).not.toContain("worker.idle.background_stopped");
    // A wait nobody asked a handover of is no handover kept.
    expect(log).not.toContain("worker.handover.kept");
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
  });

  test("past the grace the run's processes are stopped, named by command on the stream, and the checkpoint is taken before the exit", async () => {
    const signals: Array<[string, number[]]> = [];
    const told: string[] = [];
    let alive = [4243];
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["sleep"],
      signal: (pids, signal) => {
        signals.push([signal, [...pids]]);
        alive = [];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { captures, gateway, host, log } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      {
        engines,
        outsideTurnCheckpoint: { idleBackgroundGraceMs: 0 },
        wrapRun: withTaskStop((which) => told.push(which)),
      },
    );
    gateway.enqueue("start a dev server and leave it");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    // Nobody asked for this stop, so the engine's answer to the shell's end is
    // left to say something.
    expect(told).toEqual(["subagents"]);
    expect(signals).toEqual([["SIGTERM", [4243]]]);
    expect(log).toContain("worker.idle.background_stopped");
    expect(
      gateway.events
        .filter((event) => event.event === "system")
        .map((event) => event.data),
    ).toContainEqual({
      type: "system",
      subtype: "background_tasks_stopped",
      commands: ["sleep"],
    });
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
  });

  test("past the grace a live subagent is stopped and named, and the worker saves and goes", async () => {
    const told: string[] = [];
    const { captures, gateway, host, log } = harness(twoTurns.slice(0, 3), {
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 30 },
      wrapRun: withLiveSubagent((which) => {
        expect(log).toContain("worker.idle.background_grace");
        told.push(which);
      }),
    });
    gateway.enqueue("have a helper look around");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(told).toEqual(["subagents"]);
    expect(
      gateway.events
        .map((event) => event.data as Record<string, unknown>)
        .filter((data) => data.subtype === "background_tasks_stopped"),
    ).toEqual([
      {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["subagent"],
      },
    ]);
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
  });

  test("within the grace a live subagent is left alone, and a drain then stops it, saves and goes", async () => {
    const told: string[] = [];
    const { captures, gateway, host, log } = harness(twoTurns.slice(0, 3), {
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 5_000 },
      wrapRun: withLiveSubagent((which) => told.push(which)),
    });
    gateway.enqueue("have a helper look around");
    const loop = host.runLoop();
    await untilLogged(log, "worker.idle.background_grace");
    const polls = gateway.calls.filter((call) => call === "nextInput").length;
    while (
      gateway.calls.filter((call) => call === "nextInput").length <
      polls + 3
    ) {
      await Bun.sleep(2);
    }
    expect(told).toEqual([]);

    host.drain("received SIGTERM");

    expect((await loop).outcome).toBe("drained");
    expect(told).toEqual(["subagents"]);
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
    expect(gateway.checkpointCommits).toHaveLength(1);
  });

  test("with afterIdleGrace wait, the exit is put off until the work ends and nothing is stopped", async () => {
    const signals: string[] = [];
    let alive = [4243];
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["node"],
      signal: (_pids, signal) => {
        signals.push(signal);
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      {
        engines,
        outsideTurnCheckpoint: {
          idleBackgroundGraceMs: 0,
          afterIdleGrace: "wait",
        },
      },
    );
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    let exited = false;
    void loop.then(() => {
      exited = true;
    });

    await Bun.sleep(1_400);
    expect(exited).toBe(false);
    alive = [];
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(signals).toEqual([]);
    expect(gateway.checkpointCommits).toHaveLength(1);
  });

  test("a publish the infrastructure failed is retried in the lease, and the next input stays queued until it lands", async () => {
    const { captures, gateway, host } = harness(twoTurns, {
      failures: [INFRASTRUCTURE, INFRASTRUCTURE],
    });
    gateway.enqueue("first");
    gateway.enqueue("second, queued while the checkpoint is owed");

    const summary = await host.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    const firstFinalize = gateway.calls.indexOf("finalize");
    const commit = gateway.calls.indexOf("commitCheckpoint");
    expect(commit).toBeGreaterThan(firstFinalize);
    // Not one poll for input between the turn's end and its checkpoint.
    expect(gateway.calls.slice(firstFinalize, commit)).not.toContain(
      "nextInput",
    );
    expect(captures.slice(0, 3)).toEqual([
      { status: "ready", kind: "turn_end" },
      { status: "ready", kind: "between_turns" },
      { status: "ready", kind: "between_turns" },
    ]);
    expect(
      gateway.checkpointCommits.map((call) => [
        call.turn_id,
        call.checkpoint.revision,
      ]),
    ).toEqual([["1", 0]]);
    // The second turn ran after it, on its own checkpoint.
    expect(gateway.finalized[1]?.checkpoint?.revision).toBe(1);
  });

  test("a capture the workspace itself refuses does not hold the next turn, whose finalize commits", async () => {
    const { gateway, host } = harness(twoTurns, { failures: [REFUSED] });
    gateway.enqueue("write a file over the limit");
    gateway.enqueue("remove it");

    const summary = await host.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(gateway.finalized.map((call) => call.checkpoint?.revision)).toEqual([
      undefined,
      0,
    ]);
    // Covered by the second turn's own commit: nothing was owed any more.
    expect(gateway.checkpointCommits).toEqual([]);
  });

  test("past the hold's limit input is asked for again, and the checkpoint is tried once more when the idle timeout comes, which keeps the worker while it fails", async () => {
    const { captures, gateway, host, log } = harness(twoTurns, {
      everyTime: INFRASTRUCTURE,
      outsideTurnCheckpoint: { retryHoldMs: 40 },
    });
    gateway.enqueue("first");
    gateway.enqueue("second");

    const loop = host.runLoop();
    await untilLogged(log, "worker.idle.stop_blocked");
    host.drain("received SIGTERM");
    const summary = await loop;

    expect(log).toContain("worker.checkpoint.hold_ended");
    expect(summary.outcome).not.toBe("idle");
    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(gateway.checkpointCommits).toEqual([]);
    expect(captures.at(-1)?.kind).toBe("before_idle_exit");
    // The hold is spent once: the second turn's failure does not hold again.
    expect(
      log.filter((event) => event === "worker.checkpoint.hold_ended"),
    ).toHaveLength(1);
  });

  test("a commit the gateway refuses is recorded like a refused finalize and tried again at each idle timeout, not in a loop, until one lands and the worker goes", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.checkpointCommitFailure = new WorkerGatewayRequestError(
      409,
      "REQUEST_STALE",
      "No checkpoint is committed onto turn 1: a later turn has started",
      false,
    );
    const { host, log, refusals } = harness(backgroundTurn(20), {
      gateway,
      timeouts: { idleTimeoutMs: 150 },
    });
    gateway.enqueue("run a build in the background");

    const loop = host.runLoop();
    await untilLogged(log, "worker.idle.stop_blocked");
    // Between the two idle timeouts nothing is tried.
    expect(gateway.checkpointCommits).toHaveLength(2);
    gateway.checkpointCommitFailure = undefined;
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(gateway.checkpointCommits).toHaveLength(3);
    expect(refusals).toHaveLength(2);
    expect(gateway.checkpointRevision).toBe(0);
    expect(
      log.filter((event) => event === "worker.idle.stop_blocked"),
    ).toHaveLength(1);
  });

  test("a retry due before the hold's limit starts no capture when its timer fires past the limit", async () => {
    const { captures, gateway, host, log } = harness(twoTurns, {
      everyTime: INFRASTRUCTURE,
      outsideTurnCheckpoint: { retryHoldMs: 60, retryBackoffMs: [40] },
      // The backoff's timer fires 60 ms late; the short polls are on time.
      sleep: (ms) => Bun.sleep(ms >= 30 ? ms + 60 : ms),
    });
    gateway.enqueue("first");
    gateway.enqueue("second");

    const loop = host.runLoop();
    await untilLogged(log, "worker.idle.stop_blocked");
    const kinds = captures.map((capture) => capture.kind);
    host.drain("received SIGTERM");
    await loop;

    expect(log).toContain("worker.checkpoint.hold_ended");
    expect(kinds).toEqual(["turn_end", "turn_end", "before_idle_exit"]);
  });

  test("a capture refused at the turn's end is taken again before the idle exit, with no background work to wait for", async () => {
    const { captures, gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { failures: [REFUSED] },
    );
    gateway.enqueue("write a file over the limit, then remove it");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(captures).toEqual([
      { status: "ready", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(
      gateway.checkpointCommits.map((call) => [
        call.turn_id,
        call.checkpoint.revision,
      ]),
    ).toEqual([["1", 0]]);
  });

  test("an idle timeout that finds the last turn still uncovered keeps the worker, counts it, and the next input runs on the same attempt", async () => {
    const { captures, entries, gateway, host, log } = harness(twoTurns, {
      failures: [REFUSED, REFUSED],
    });
    gateway.enqueue("write a file over the limit");

    const loop = host.runLoop();
    await untilLogged(log, "worker.idle.stop_blocked");
    expect(log).not.toContain("worker.stopping");
    gateway.enqueue("go on");
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      gateway.calls.filter((call) => call === "bootstrapClaim"),
    ).toHaveLength(1);
    expect(captures.map((capture) => capture.kind)).toEqual([
      "turn_end",
      "before_idle_exit",
      "turn_end",
    ]);
    // The second turn's own checkpoint covers both.
    expect(gateway.finalized.map((call) => call.checkpoint?.revision)).toEqual([
      undefined,
      0,
    ]);
    expect(
      entries.filter((entry) => entry.event === "worker.idle.stop_blocked"),
    ).toEqual([
      {
        event: "worker.idle.stop_blocked",
        fields: {
          reason: "uncovered_turn",
          turn_id: "1",
          failures: 1,
          metric: "idle_stop_blocked_total",
          value: 1,
        },
      },
    ]);
    // No handover was asked of it: none is counted as kept.
    expect(log).not.toContain("worker.handover.kept");
  });

  test("an uncovered turn's capture is tried again at each idle timeout, and the worker goes once one lands", async () => {
    const { captures, gateway, host, log } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { failures: [REFUSED, REFUSED, REFUSED] },
    );
    gateway.enqueue("write a file over the limit, then remove it later");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(
      log.filter((event) => event === "worker.idle.stop_blocked"),
    ).toHaveLength(2);
    expect(captures.map((capture) => capture.kind)).toEqual([
      "turn_end",
      "before_idle_exit",
      "before_idle_exit",
      "before_idle_exit",
    ]);
    expect(
      gateway.checkpointCommits.map((call) => [
        call.turn_id,
        call.checkpoint.revision,
      ]),
    ).toEqual([["1", 0]]);
  });

  const oneTurn: ScriptedStep[] = twoTurns.slice(0, 3);
  const TOO_LARGE: CaptureRefusal = {
    ...REFUSED,
    reason: "workspace_too_large",
  };

  test("the captures of an idle worker that fail come ever further apart, and a workspace over its limit is not read again", async () => {
    const tried = async (everyTime: CaptureRefusal, idleRetryMs: number[]) => {
      const { captures, gateway, host, log } = harness(oneTurn, {
        everyTime,
        outsideTurnCheckpoint: { idleRetryMs, retryHoldMs: 1 },
      });
      gateway.enqueue("write a file");
      const loop = host.runLoop();
      await untilLogged(log, "worker.idle.stop_blocked");
      await Bun.sleep(400);
      host.drain("received SIGTERM");
      await loop;
      return captures.filter((capture) => capture.kind === "before_idle_exit");
    };
    const [again, held, large] = await Promise.all([
      tried(REFUSED, [20, 60_000]),
      tried(REFUSED, [60_000]),
      tried(TOO_LARGE, [20]),
    ]);
    // The drain captures once more itself.
    expect(again).toHaveLength(3);
    expect(held).toHaveLength(2);
    expect(large).toHaveLength(2);
  });

  /** Tells every poll after the first turn to go for a new worker. */
  class RepeatedStop extends FakeWorkerGateway {
    told = 0;
    override async nextInput(
      request: Parameters<FakeWorkerGateway["nextInput"]>[0],
    ) {
      if (this.finalized.length > 0) {
        this.told += 1;
        // What a round trip to the server costs.
        await Bun.sleep(2);
        this.askBackgroundStop({ stop_background_for: "worker_change" });
      }
      return super.nextInput(request);
    }
  }

  test("a stop for a new worker told again and again neither brings a failed save forward nor puts the next one off", async () => {
    const tried = async (everyTime: CaptureRefusal, idleRetryMs: number[]) => {
      const gateway = new RepeatedStop();
      const { captures, host, log } = harness(oneTurn, {
        everyTime,
        gateway,
        outsideTurnCheckpoint: {
          idleRetryMs,
          idleRetrySpread: 0,
          retryBackoffMs: [20],
          retryHoldMs: 1,
        },
      });
      gateway.enqueue("write a file");
      const loop = host.runLoop();
      await untilLogged(log, "worker.idle.stop_blocked");
      await Bun.sleep(600);
      const saves = captures.filter(({ kind }) => kind === "before_idle_exit");
      const { told } = gateway;
      host.drain("received SIGTERM");
      await loop;
      return { saves: saves.length, told };
    };
    const [due, held, large] = await Promise.all([
      tried(REFUSED, [200, 60_000]),
      tried(REFUSED, [60_000]),
      tried(TOO_LARGE, [20]),
    ]);
    expect(due.saves).toBe(2);
    expect(held.saves).toBe(1);
    expect(large.saves).toBe(1);
    for (const { told } of [due, held, large]) {
      expect(told).toBeGreaterThan(3);
      // Held back between polls: 600 ms at 20 ms each, and the slack of a run.
      expect(told).toBeLessThan(60);
    }
  });

  test("a worker set to wait its background work out rests between those polls too", async () => {
    let alive = [4242];
    const gateway = new RepeatedStop();
    const { host, log } = harness(oneTurn, {
      engines: {
        exited: async () => true,
        running: [],
        kill() {},
        descendants: async () => alive,
      },
      gateway,
      outsideTurnCheckpoint: { afterIdleGrace: "wait", retryBackoffMs: [20] },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await untilLogged(log, "worker.idle.background_grace");
    const before = gateway.told;
    await Bun.sleep(400);
    const told = gateway.told - before;
    expect(told).toBeGreaterThan(3);
    expect(told).toBeLessThan(40);
    alive = [];
    expect((await loop).outcome).toBe("idle");
  });

  test("a stop for a new worker that follows a poll without one is tried at once", async () => {
    const { captures, gateway, host, log } = harness(oneTurn, {
      everyTime: REFUSED,
      outsideTurnCheckpoint: { idleRetryMs: [60_000] },
      timeouts: { idleTimeoutMs: 60_000 },
    });
    const saves = () =>
      captures.filter(({ kind }) => kind === "before_idle_exit").length;
    gateway.enqueue("write a file");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.askBackgroundStop({ stop_background_for: "worker_change" });
    await untilLogged(log, "worker.idle.stop_blocked");
    expect(saves()).toBe(1);
    const polled = gateway.calls.filter((call) => call === "nextInput").length;
    await eventually(
      () =>
        gateway.calls.filter((call) => call === "nextInput").length >=
        polled + 3,
    );
    gateway.askBackgroundStop({ stop_background_for: "worker_change" });
    await eventually(() => saves() === 2);
    host.drain("received SIGTERM");
    await loop;
  });

  /** An idle worker that could not save, told to go without; it holds a volume it can seal. */
  async function toldToGo(
    refused: { everyTime: CaptureRefusal } | { failures: CaptureRefusal[] },
    refusesUnsaved = false,
  ) {
    const root = await mkdtemp(join(tmpdir(), "leave-unsaved-"));
    await mkdir(join(root, ".git"));
    const gateway = new FakeWorkerGateway();
    gateway.refusesUnsaved = refusesUnsaved;
    let seals = 0;
    Object.assign(gateway, {
      workspaceStamp: async () => {
        seals += 1;
        return { nonce: "seal-nonce" };
      },
    });
    let captures: Capture[] = [];
    try {
      const { entries, host, log } = harness(oneTurn, {
        engines: {
          exited: async () => true,
          running: [],
          kill() {},
          alone: async () => true,
        },
        gateway,
        outsideTurnCheckpoint: { idleRetryMs: [60_000] },
        port: (held) => {
          const named =
            "everyTime" in refused
              ? namingPort(held, [], refused.everyTime)
              : namingPort(held, refused.failures);
          captures = named.captures;
          return {
            ...named.port,
            workspaceSeal: async () => ({
              revision: 0,
              manifest_sha256: "a".repeat(64),
              fingerprint: "d".repeat(64),
            }),
          };
        },
        sealRoot: root,
      });
      gateway.enqueue("write a file");
      const loop = host.runLoop();
      await untilLogged(log, "worker.idle.stop_blocked");
      const before = captures.length;
      // As a poll that reads a seat handover says it.
      gateway.askBackgroundStop();
      gateway.askLeaveUnsaved();
      const { outcome } = await loop;
      return {
        blocked: log.filter((event) => event === "worker.idle.stop_blocked"),
        capturedAfter: captures.length - before,
        gateway,
        kept: log.includes("worker.handover.kept"),
        outcome,
        seals,
        stopped: entries.find((entry) => entry.event === "worker.stopped")
          ?.fields,
      };
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }

  test("told to go without its last save, a worker captures once more, seals nothing and names the turn on its release", async () => {
    const left = await toldToGo({ everyTime: TOO_LARGE });

    expect(left.outcome).toBe("idle");
    expect(left.capturedAfter).toBe(1);
    expect(left.seals).toBe(0);
    expect(left.gateway.releases.map((release) => release.unsaved)).toEqual([
      { turn_id: "1", reason: "workspace_too_large" },
    ]);
    expect(left.stopped).toEqual(stopCounted("idle", "unsaved"));
    // It went: neither a stop blocked, past the one before, nor a seat kept.
    expect(left.blocked).toHaveLength(1);
    expect(left.kept).toBe(false);
  });

  test("told to go without its last save, a worker whose capture lands goes as any idle one does", async () => {
    const left = await toldToGo({ failures: [REFUSED, REFUSED] });

    expect(left.outcome).toBe("idle");
    expect(left.gateway.checkpointCommits).toHaveLength(1);
    expect(left.seals).toBe(1);
    expect(left.gateway.releases).toHaveLength(1);
    expect(left.gateway.releases[0]?.unsaved).toBeUndefined();
    expect(left.stopped).toEqual(stopCounted("idle", "idle"));
  });

  test.each([
    ["out of budget", "idle"],
    ["asked by the scheduler to drain", "idle"],
    ["told by a signal to stop", "drained"],
  ] as const)(
    "a worker %s names the turn its last capture did not save",
    async (why, outcome) => {
      for (const saved of [false, true]) {
        const { gateway, host, log } = harness(oneTurn, {
          ...(saved ? { failures: [TOO_LARGE] } : { everyTime: TOO_LARGE }),
          timeouts: { idleTimeoutMs: 60_000 },
        });
        gateway.enqueue("write a file");
        const loop = host.runLoop();
        await eventually(() => gateway.finalized.length === 1);
        if (why === "out of budget") gateway.overBudget = true;
        else if (why === "told by a signal to stop") host.drain("SIGTERM");
        else gateway.requestDrain();

        expect((await loop).outcome).toBe(outcome);
        expect(log).toContain("worker.released");
        expect(gateway.releases.map((release) => release.unsaved)).toEqual([
          saved ? undefined : { turn_id: "1", reason: "workspace_too_large" },
        ]);
      }
    },
  );

  test("a gateway that does not know the field still gets the release", async () => {
    const { gateway } = await toldToGo({ everyTime: TOO_LARGE }, true);

    expect(gateway.releases.map((release) => release.unsaved ?? null)).toEqual([
      { turn_id: "1", reason: "workspace_too_large" },
      null,
    ]);
  });

  test("a hold ends at its limit, not a backoff step past it, and no capture starts once it has", async () => {
    const { captures, gateway, host, log } = harness(twoTurns, {
      everyTime: INFRASTRUCTURE,
      outsideTurnCheckpoint: { retryHoldMs: 60, retryBackoffMs: [5_000] },
    });
    gateway.enqueue("first");
    gateway.enqueue("second");
    const started = performance.now();

    const loop = host.runLoop();
    await untilLogged(log, "worker.idle.stop_blocked");
    const kinds = captures.map((capture) => capture.kind);
    // One backoff step is 5 s; the hold gave the second turn its input after
    // 60 ms.
    expect(performance.now() - started).toBeLessThan(2_500);
    host.drain("received SIGTERM");
    const summary = await loop;

    expect(log).toContain("worker.checkpoint.hold_ended");
    expect(kinds).toEqual(["turn_end", "turn_end", "before_idle_exit"]);
    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
  });

  test("a capture the engine began answering a finished task during is given up, and taken again once that answer has ended", async () => {
    const { captures, gateway, host, refusals } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        // The task's end reaches the engine while the turn's capture runs.
        { type: "delay", delayMs: 30 },
        {
          type: "emit",
          message: { type: "system", subtype: "task_notification" },
        },
        { type: "delay", delayMs: 150 },
        {
          type: "emit",
          message: { ...resultMessage(SESSION_ID, 1), user_message_uuid: null },
        },
        { type: "await-input" },
      ],
      { captureMs: 90, timeouts: { idleTimeoutMs: 600 } },
    );
    gateway.enqueue("sleep 1 in the background and stop");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    // The turn's own capture held the notification without the answer.
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    expect(refusals).toEqual([
      "the engine began an answer of its own during the capture",
    ]);
    expect(captures).toEqual([
      { status: "ready", kind: "turn_end" },
      { status: "ready", kind: "between_turns" },
    ]);
    expect(
      gateway.checkpointCommits.map((call) => [
        call.turn_id,
        call.checkpoint.revision,
      ]),
    ).toEqual([["1", 0]]);
  });

  test("a capture is given up as well when that answer began and ended while it ran", async () => {
    const { captures, gateway, host, refusals } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "delay", delayMs: 30 },
        {
          type: "emit",
          message: { type: "system", subtype: "task_notification" },
        },
        { type: "delay", delayMs: 20 },
        {
          type: "emit",
          message: { ...resultMessage(SESSION_ID, 1), user_message_uuid: null },
        },
        { type: "await-input" },
      ],
      { captureMs: 150, timeouts: { idleTimeoutMs: 800 } },
    );
    gateway.enqueue("sleep 1 in the background and stop");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    expect(refusals).toHaveLength(1);
    expect(captures).toEqual([
      { status: "ready", kind: "turn_end" },
      { status: "ready", kind: "between_turns" },
    ]);
    expect(gateway.checkpointCommits.map((call) => call.turn_id)).toEqual([
      "1",
    ]);
  });

  test("the capture before an idle exit that the engine's answer cut into is taken once more when the answer has ended", async () => {
    let alive = [4243];
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["sleep"],
      signal: () => {
        alive = [];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { captures, gateway, host, refusals } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        // Told its work was stopped, the engine answers while the exit's
        // capture is running: the turn's own capture waits a second for the
        // process to leave, the exit follows it, and its capture runs for
        // most of the next one.
        { type: "delay", delayMs: 1_500 },
        {
          type: "emit",
          message: { type: "system", subtype: "task_notification" },
        },
        { type: "delay", delayMs: 20 },
        {
          type: "emit",
          message: { ...resultMessage(SESSION_ID, 1), user_message_uuid: null },
        },
        { type: "await-input" },
      ],
      {
        captureMs: 800,
        engines,
        outsideTurnCheckpoint: {
          idleBackgroundGraceMs: 0,
          settleWaitMs: 2_000,
        },
      },
    );
    gateway.enqueue("start a dev server and leave it");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(refusals).toHaveLength(1);
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits.map((call) => call.turn_id)).toEqual([
      "1",
    ]);
  }, 15_000);

  test("a run that never says whether it is quiet fails the worker at its budget instead of holding the session", async () => {
    let finalized = false;
    const { gateway, host, log } = harness(backgroundTurn(20), {
      timeouts: { idleTimeoutMs: 5_000, startupTimeoutMs: 150 },
      wrapRun: (run) =>
        new Proxy(run, {
          get(target, key, receiver) {
            if (key === "prepareCheckpoint") {
              return (...args: Parameters<AgentRun["prepareCheckpoint"]>) =>
                finalized
                  ? new Promise<never>(() => {})
                  : target.prepareCheckpoint(...args);
            }
            const value = Reflect.get(target, key, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    });
    const finalize = gateway.finalize.bind(gateway);
    gateway.finalize = async (request) => {
      const answer = await finalize(request);
      finalized = true;
      return answer;
    };
    gateway.enqueue("run a build in the background");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("failed");
    expect(log).toContain("worker.stage.timeout");
    expect(gateway.checkpointCommits).toEqual([]);
  }, 10_000);

  test("a server without the commit route is asked once for a turn: the debt is dropped and what was uploaded is given up", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.checkpointCommitFailure = new WorkerGatewayRequestError(
      404,
      "NOT_FOUND",
      "Not found",
      false,
    );
    const { captures, host, refusals } = harness(backgroundTurn(20), {
      gateway,
      timeouts: { idleTimeoutMs: 150 },
    });
    gateway.enqueue("run a build in the background");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(gateway.checkpointCommits).toHaveLength(1);
    expect(
      captures.filter((capture) => capture.status === "ready"),
    ).toHaveLength(1);
    expect(refusals).toHaveLength(1);
  });

  test("an answer the engine gives on its own after the turn's checkpoint is captured again", async () => {
    const { captures, gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "delay", delayMs: 40 },
        {
          type: "emit",
          message: {
            type: "assistant",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "done" }],
            },
            parent_tool_use_id: null,
          },
        },
        {
          type: "emit",
          message: { ...resultMessage(SESSION_ID, 1), user_message_uuid: null },
        },
        { type: "await-input" },
      ],
      { timeouts: { idleTimeoutMs: 250 } },
    );
    gateway.enqueue("sleep 90 in the background, then say done");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(captures).toEqual([
      { status: "ready", kind: "turn_end" },
      { status: "ready", kind: "between_turns" },
    ]);
    expect(gateway.finalized[0]?.checkpoint?.revision).toBe(0);
    expect(
      gateway.checkpointCommits.map((call) => [
        call.turn_id,
        call.checkpoint.revision,
      ]),
    ).toEqual([["1", 1]]);
  });

  test("the engine's own answer to a task that ended between turns does not end the turn a person opened meanwhile", async () => {
    const { entries, gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: costed(resultMessage(SESSION_ID, 1), 0.25) },
        ...ownAnswerBegins,
        // The person's input reaches the engine while that answer runs.
        { type: "await-input" },
        { type: "emit", message: costed(namelessResult, 0.5) },
        // The model at work on turn 2, after the other answer's result.
        { type: "delay", delayMs: 100 },
        { type: "emit", message: reply("turn 2") },
        { type: "emit", message: costed(resultMessage(SESSION_ID, 2), 1) },
        { type: "await-input" },
      ],
      { wrapRun: holdingInputCheck(30) },
    );
    gateway.enqueue("build in the background");
    gateway.enqueue("and then this");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(
      gateway.finalized.map((call) => [
        call.turn_id,
        call.terminal.status,
        call.terminal.cost_usd,
      ]),
    ).toEqual([
      ["1", "completed", 0.25],
      ["2", "completed", 0.75],
    ]);
    // That result did not end turn 2's own time: what followed it is still
    // the model's, not the wrap-up.
    const phases = gateway.finalized[1]?.terminal.phases_ms;
    expect(phases?.model).toBeGreaterThanOrEqual(90);
    expect(phases?.wrap_up).toBeLessThan(90);
    expect(
      entries.flatMap((entry) =>
        entry.event === "worker.stopping" ? [entry.fields?.kind] : [],
      ),
    ).toEqual(["idle"]);
  });

  test("the engine's own answer that ends before the person's input is sent leaves that turn to its own result", async () => {
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        ...ownAnswerBegins,
        { type: "delay", delayMs: 20 },
        { type: "emit", message: namelessResult },
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
      ],
      // Turn 2 is open and its input still being checked when the answer ends.
      { wrapRun: holdingInputCheck(80) },
    );
    gateway.enqueue("build in the background");
    gateway.enqueue("and then this");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "completed", reason: null },
    ]);
  });

  test("a result naming no input that no answer of the engine's own began still ends the open turn unknown, sent or not", async () => {
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "delay", delayMs: 20 },
        { type: "emit", message: namelessResult },
        { type: "await-input" },
      ],
      { wrapRun: holdingInputCheck(80) },
    );
    gateway.enqueue("first");
    gateway.enqueue("second");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      {
        turnId: "2",
        status: "outcome_unknown",
        reason: "The engine reported a result it attributed to no input",
      },
    ]);
  });

  test("a turn a person stopped settles on the engine's own answer's result as before", async () => {
    const gateway = new FakeWorkerGateway();
    const { host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        ...ownAnswerBegins,
        { type: "await-input" },
        { type: "delay", delayMs: 60 },
        { type: "emit", message: namelessResult },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
      ],
      {
        gateway,
        // The stop is taken, and the engine goes on to end its own answer.
        wrapRun: (run) =>
          new Proxy(holdingInputCheck(30)(run), {
            get(target, key, receiver) {
              if (key === "interrupt") {
                return async () => ({ stillQueued: [] });
              }
              const value = Reflect.get(target, key, receiver);
              return typeof value === "function" ? value.bind(target) : value;
            },
          }),
      },
    );
    gateway.enqueue("build in the background");
    gateway.enqueue("and then this");
    const loop = host.runLoop();
    await eventually(() => runtime.inputs.length === 2);
    gateway.interrupt("2");

    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      {
        turnId: "2",
        status: "outcome_unknown",
        reason: "The engine reported a result it attributed to no input",
      },
    ]);
  });

  test("the engine's own answer that takes the person's input in and names it completes that turn", async () => {
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        ...ownAnswerBegins,
        { type: "await-input" },
        { type: "emit", message: reply("and this, too") },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
      ],
      { wrapRun: holdingInputCheck(30) },
    );
    gateway.enqueue("build in the background");
    gateway.enqueue("and then this");
    const loop = host.runLoop();

    // Left open, the turn would wait on a result that never comes.
    await eventually(() => gateway.finalized.length === 2, 2_000);
    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "completed", reason: null },
    ]);
  });

  test("a turn out of time before its input went out fails the worker on the engine's own answer's nameless result, as before", async () => {
    let first: string | undefined;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        ...ownAnswerBegins,
        { type: "delay", delayMs: 150 },
        { type: "emit", message: namelessResult },
        { type: "await-input" },
      ],
      {
        timeouts: {
          maxTurnMs: 50,
          interruptGraceMs: 300,
          drainTimeoutMs: 10_000,
        },
        wrapRun: (run) =>
          overriding(run, {
            // Turn 2's check never answers, so its input never goes out.
            holdsInput: (uuid) => {
              first ??= uuid;
              return uuid === first
                ? run.holdsInput(uuid)
                : new Promise(() => {});
            },
            ...takesNoInterrupt,
          }),
      },
    );
    gateway.enqueue("build in the background");
    gateway.enqueue("and then this");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "outcome_unknown", reason: "turn_timeout" },
    ]);
    expect(summary.outcome).toBe("failed");
    expect(summary.reason).toContain("answered for no input");
  });

  test("a turn cut at a limit settles on the engine's own answer's nameless result, as before", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.stallAfterSec = 0.1;
    const { host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        ...ownAnswerBegins,
        { type: "await-input" },
        // Quiet past the stall time: the worker cuts the turn.
        { type: "delay", delayMs: 300 },
        { type: "emit", message: namelessResult },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
      ],
      {
        gateway,
        timeouts: { interruptGraceMs: 1_000 },
        wrapRun: (run) =>
          overriding(holdingInputCheck(30)(run), takesNoInterrupt),
      },
    );
    gateway.enqueue("build in the background");
    gateway.enqueue("and then this");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      {
        turnId: "2",
        status: "outcome_unknown",
        reason: "The engine reported a result it attributed to no input",
      },
    ]);
  });

  test("a turn being parked settles on the engine's own answer's nameless result, as before", async () => {
    const { gateway, host, log } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        ...ownAnswerBegins,
        { type: "await-input" },
        {
          type: "permissions",
          requests: [
            {
              input: { command: "ls" },
              requestId: "sdk-ls",
              tool: "Bash",
              toolUseId: "toolu_ls",
            },
          ],
        },
        { type: "delay", delayMs: 30 },
        { type: "emit", message: namelessResult },
        { type: "await-input" },
      ],
      {
        timeouts: {
          drainTimeoutMs: 2_000,
          heartbeatIntervalMs: 5,
          questionTimeoutMs: 30_000,
        },
        wrapRun: (run) =>
          overriding(holdingInputCheck(30)(run), takesNoInterrupt),
      },
    );
    gateway.enqueue("build in the background");
    gateway.enqueue("and then this");
    const loop = host.runLoop();
    await eventually(
      () =>
        gateway.registrations.length === 1 &&
        gateway.calls.lastIndexOf("pendingControl") >
          gateway.calls.indexOf("registerPending"),
    );
    gateway.control = {
      control_id: crypto.randomUUID(),
      kind: "park",
      target_turn_id: null,
      issued_at: new Date().toISOString(),
    };

    const summary = await loop;

    expect(log).toContain("worker.turn.parking");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      {
        turnId: "2",
        status: "outcome_unknown",
        reason: "The engine reported a result it attributed to no input",
      },
    ]);
  });
});

/** An engine that takes an interrupt and goes on with what it was doing. */
const takesNoInterrupt: Pick<AgentRun, "interrupt"> = {
  interrupt: async () => ({ stillQueued: [] }),
};

/** `run` with some of its members replaced. */
function overriding(run: AgentRun, members: Partial<AgentRun>): AgentRun {
  return new Proxy(run, {
    get(target, key, receiver) {
      if (key in members) return members[key as keyof AgentRun];
      const value = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** What an answer the engine gives on its own begins with: a task ended. */
const ownAnswerBegins: ScriptedStep[] = [
  { type: "emit", message: { type: "system", subtype: "task_notification" } },
  { type: "emit", message: { type: "system", subtype: "init" } },
  { type: "emit", message: reply("the build is done") },
];

const namelessResult: EngineMessage = {
  ...resultMessage(SESSION_ID, 1),
  user_message_uuid: null,
};

function costed(message: EngineMessage, totalUsd: number): EngineMessage {
  return { ...message, total_cost_usd: totalUsd };
}

function reply(text: string): EngineMessage {
  return {
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
    parent_tool_use_id: null,
  };
}

/** Holds each input's check for `ms`: the turn is open, its input not yet sent. */
function holdingInputCheck(ms: number) {
  return (run: AgentRun): AgentRun =>
    new Proxy(run, {
      get(target, key, receiver) {
        if (key === "holdsInput") {
          return async (uuid: string) => {
            await Bun.sleep(ms);
            return target.holdsInput(uuid);
          };
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
}

/** One process left under the run; a signal ends it. */
function oneProcess(command = "sleep") {
  const signals: Array<[string, number[]]> = [];
  let alive = [4243];
  const engines: EngineExitWatch = {
    descendants: async () => alive,
    commands: async () => [command],
    signal: (pids, signal) => {
      signals.push([signal, [...pids]]);
      alive = [];
    },
    exited: async () => true,
    running: [],
    kill() {},
  };
  return {
    engines,
    signals,
    end: () => {
      alive = [];
    },
  };
}

const oneTurn: ScriptedStep[] = [
  { type: "await-input" },
  { type: "emit", message: resultMessage(SESSION_ID, 1) },
  { type: "await-input" },
];

async function eventually(check: () => boolean, ms = 5_000): Promise<void> {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) throw new Error("the condition never held");
    await Bun.sleep(5);
  }
}

/**
 * A capture in the stages SessionCheckpoints runs: a key from the gateway,
 * the bundle and the manifest uploaded to the store. A write the store fails
 * is a request that did not get through (`infrastructure`), as it is there
 * ("a store that fails an upload" in session-checkpoints.test.ts).
 */
function stagedPort(
  gateway: FakeWorkerGateway,
  objects: MemoryCheckpointObjectStore,
) {
  const captures: Array<Capture & { at: number }> = [];
  const port: WorkerCheckpointPort = {
    restorePlan: async () => ({ mode: "new" }),
    capture: async (preparation, context) => {
      captures.push({
        status: preparation.status,
        kind: context.captureKind ?? "turn_end",
        at: performance.now(),
      });
      if (preparation.status !== "ready") {
        context.refused?.({
          reason: preparation.reason,
          infrastructure: false,
        });
        return null;
      }
      const answer = await gateway.requestCheckpoint({
        ...context.scope,
        preparation: { status: "ready" },
      });
      if (answer.status !== "ready") return null;
      const bytes = new TextEncoder().encode(`revision ${answer.revision}`);
      try {
        await objects.putImmutable(
          answer.manifest_ref.replace(/manifest\.json$/, "workspace.bundle"),
          bytes,
        );
        await objects.putImmutable(answer.manifest_ref, bytes);
      } catch {
        context.refused?.({ reason: "publish_failed", infrastructure: true });
        return null;
      }
      return {
        revision: answer.revision,
        manifest_ref: answer.manifest_ref,
        manifest_sha256: "a".repeat(64),
      };
    },
  };
  return { captures, port };
}

/** The gateway calls from the first finalize to the last checkpoint commit. */
function heldStretch(gateway: FakeWorkerGateway): string[] {
  return gateway.calls.slice(
    gateway.calls.indexOf("finalize"),
    gateway.calls.lastIndexOf("commitCheckpoint"),
  );
}

type Entry = { event: string; fields?: Record<string, unknown> };

/** The fields of each log line of an event. */
function fieldsOf(entries: Entry[], event: string) {
  return entries.flatMap((entry) =>
    entry.event === event ? [entry.fields] : [],
  );
}

function drainCaptureSettled(
  askedBy: "gateway" | "signal",
  result: "budget_spent" | "captured" | "failed",
) {
  return expect.objectContaining({
    turn_id: "1",
    asked_by: askedBy,
    result,
    metric: "drain_capture_owed_seconds",
    value: expect.any(Number),
  });
}

function stopCounted(kind: string, cause: string) {
  return { kind, cause, metric: "worker_stops_total", value: 1 };
}

describe("WorkerHost counts how a spent budget's exit left the last turn", () => {
  // Neither idle clock comes due: only the budget answer ends these.
  const NEVER_IDLE = {
    outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
    timeouts: { idleTimeoutMs: 60_000 },
  };

  function budgetSettled(result: "captured" | "failed") {
    return expect.objectContaining({
      turn_id: "1",
      result,
      metric: "budget_capture_owed_seconds",
      value: expect.any(Number),
    });
  }

  test("a turn owed a capture is captured once the run is quiet, and the stop is counted as budget_exceeded", async () => {
    const { entries, gateway, host } = harness(oneTurn, {
      ...NEVER_IDLE,
      failures: [REFUSED],
    });
    gateway.enqueue("say hi");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.overBudget = true;
    const summary = await loop;

    expect(summary.reason).toContain("BUDGET_EXCEEDED");
    expect(fieldsOf(entries, "worker.budget.capture_owed_settled")).toEqual([
      budgetSettled("captured"),
    ]);
    expect(fieldsOf(entries, "worker.stopped")).toEqual([
      stopCounted("idle", "budget_exceeded"),
    ]);
  });

  test("background work is stopped for the capture, and a capture that still fails lets the worker go", async () => {
    const work = oneProcess();
    const { captures, entries, gateway, host, log } = harness(oneTurn, {
      ...NEVER_IDLE,
      engines: work.engines,
      everyTime: INFRASTRUCTURE,
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.overBudget = true;
    await loop;

    expect(log).toContain("worker.idle.background_stopped");
    expect(captures).toHaveLength(2);
    // Not a worker kept on: that metric is for the idle exit's.
    expect(log).not.toContain("worker.idle.stop_blocked");
    expect(gateway.checkpointCommits).toEqual([]);
    expect(fieldsOf(entries, "worker.budget.capture_owed_settled")).toEqual([
      budgetSettled("failed"),
    ]);
    expect(fieldsOf(entries, "worker.stopped")).toEqual([
      stopCounted("idle", "budget_exceeded"),
    ]);
  });
});

describe("WorkerHost whose HOME its turns have filled", () => {
  test("goes after the turn that filled it, once that is saved, and leaves the next input to another worker", async () => {
    const work = oneProcess();
    const { entries, gateway, host } = harness(oneTurn, {
      engines: work.engines,
      homeRoom: async () => HOME_ROOM_BYTES - 1,
      timeouts: { drainTimeoutMs: 5_000 },
    });
    gateway.enqueue("fill HOME, and leave a server running");
    gateway.enqueue("clean it up");
    const summary = await host.runLoop();

    expect(summary.outcome).toBe("drained");
    expect(summary.turns.map(({ turnId }) => turnId)).toEqual(["1"]);
    expect(fieldsOf(entries, "worker.stopped")).toEqual([
      stopCounted("drain", "home_full"),
    ]);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
    expect(gateway.calls.lastIndexOf("commitCheckpoint")).toBeLessThan(
      gateway.calls.indexOf("release"),
    );
  });

  test.each([
    ["has just enough room", async () => HOME_ROOM_BYTES],
    [
      "cannot be measured",
      async () => {
        throw new Error("statfs");
      },
    ],
  ])("stays for the next input while HOME %s", async (_, homeRoom) => {
    const { gateway, host } = harness(twoTurns, { homeRoom });
    gateway.enqueue("one");
    gateway.enqueue("two");
    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(summary.turns.map(({ turnId }) => turnId)).toEqual(["1", "2"]);
  });
});

describe("WorkerHost drained while it owes the last turn a checkpoint", () => {
  test("a drain during the background grace stops the work at once and takes the checkpoint before the exit", async () => {
    const work = oneProcess();
    const { captures, entries, gateway, host, log } = harness(oneTurn, {
      engines: work.engines,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 5_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => log.includes("worker.idle.background_grace"));

    const drainedAt = performance.now();
    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    // Not the grace's minute: the work is stopped as soon as the drain comes.
    expect(performance.now() - drainedAt).toBeLessThan(4_000);
    expect(work.signals).toEqual([["SIGTERM", [4243]]]);
    expect(log).toContain("worker.drain.capture_owed");
    const settled = fieldsOf(entries, "worker.drain.capture_owed_settled");
    expect(settled).toEqual([drainCaptureSettled("signal", "captured")]);
    // The capture's own part, after the stop and the settle, within the whole.
    const [{ capture_seconds, value }] = settled as [Record<string, number>];
    expect(capture_seconds).toBeGreaterThanOrEqual(0);
    expect(capture_seconds).toBeLessThanOrEqual(value as number);
    expect(fieldsOf(entries, "worker.stopped")).toEqual([
      stopCounted("drain", "drain_signal"),
    ]);
    expect(
      gateway.events
        .filter((event) => event.event === "system")
        .map((event) => event.data),
    ).toContainEqual({
      type: "system",
      subtype: "background_tasks_stopped",
      commands: ["sleep"],
    });
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(
      gateway.checkpointCommits.map((commit) => [
        commit.turn_id,
        commit.checkpoint.revision,
      ]),
    ).toEqual([["1", 0]]);
    expect(gateway.checkpointRevision).toBe(0);
    // Committed while the lease was held, then released as a drain.
    expect(gateway.calls.lastIndexOf("commitCheckpoint")).toBeLessThan(
      gateway.calls.indexOf("release"),
    );
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      "drain",
    ]);
  });

  test("a drain whose capture fails leaves the turn uncovered and still drains", async () => {
    const work = oneProcess();
    const { captures, entries, gateway, host, log } = harness(oneTurn, {
      engines: work.engines,
      everyTime: INFRASTRUCTURE,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 5_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => log.includes("worker.idle.background_grace"));

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(work.signals).toEqual([["SIGTERM", [4243]]]);
    expect(fieldsOf(entries, "worker.drain.capture_owed_settled")).toEqual([
      drainCaptureSettled("signal", "failed"),
    ]);
    // Tried once, not held: the drain is no time to wait out a store.
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits).toEqual([]);
    expect(gateway.checkpointRevision).toBeNull();
    expect(gateway.releases).toHaveLength(1);
  });

  test("a drain after a covered turn takes no capture", async () => {
    const { captures, gateway, host, log } = harness(oneTurn, {
      timeouts: { drainTimeoutMs: 5_000, idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("say hi");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(log).not.toContain("worker.drain.capture_owed");
    expect(captures).toEqual([{ status: "ready", kind: "turn_end" }]);
    expect(gateway.checkpointCommits).toEqual([]);
  });

  test("a drain capture that never returns is given up at the drain budget", async () => {
    const work = oneProcess();
    const { captures, entries, gateway, host, log } = harness(oneTurn, {
      engines: work.engines,
      captureMs: 5_000,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 500 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => log.includes("worker.idle.background_grace"));

    const drainedAt = performance.now();
    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(fieldsOf(entries, "worker.drain.capture_owed_settled")).toEqual([
      drainCaptureSettled("signal", "budget_spent"),
    ]);
    // The capture had begun, and the worker released while it still ran.
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
    expect(performance.now() - drainedAt).toBeLessThan(4_000);
    expect(gateway.checkpointCommits).toEqual([]);
    expect(gateway.releases).toHaveLength(1);
  });

  test("a drain commit the gateway never answers is left at the drain budget, and the release still goes out", async () => {
    const work = oneProcess();
    class SilentCommits extends FakeWorkerGateway {
      override commitCheckpoint(
        request: Parameters<FakeWorkerGateway["commitCheckpoint"]>[0],
      ) {
        this.calls.push("commitCheckpoint");
        this.checkpointCommits.push(request);
        return new Promise<never>(() => {});
      }
    }
    const gateway = new SilentCommits();
    const { host, log } = harness(oneTurn, {
      engines: work.engines,
      gateway,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 500 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => log.includes("worker.idle.background_grace"));

    const drainedAt = performance.now();
    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(gateway.checkpointCommits).toHaveLength(1);
    expect(performance.now() - drainedAt).toBeLessThan(4_000);
    expect(log).toContain("worker.checkpoint.failed");
    expect(log).not.toContain("worker.checkpoint.committed");
    expect(gateway.calls.indexOf("release")).toBeGreaterThan(
      gateway.calls.indexOf("commitCheckpoint"),
    );
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      "drain",
    ]);
  });

  test("a drain that comes while the idle exit is stopping the work stops what is left and announces it once", async () => {
    const signals: string[] = [];
    let alive = [4243];
    // SIGTERM is ignored; only SIGKILL ends it.
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["node"],
      signal: (_pids, signal) => {
        signals.push(signal);
        if (signal === "SIGKILL") alive = [];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { captures, gateway, host } = harness(oneTurn, {
      engines,
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 0,
        stopSignalWaitMs: 300,
      },
      timeouts: { drainTimeoutMs: 5_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => signals.length === 1);

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(signals).toContain("SIGKILL");
    expect(
      gateway.events.filter(
        (event) =>
          event.event === "system" &&
          (event.data as { subtype?: string }).subtype ===
            "background_tasks_stopped",
      ),
    ).toHaveLength(1);
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
  });

  test("a process scan that stalls while the idle exit checks the work does not hold a drain past its budget", async () => {
    let stalled = false;
    let entered = 0;
    const engines: EngineExitWatch = {
      descendants: () => {
        if (!stalled) return Promise.resolve([4243]);
        entered += 1;
        return new Promise<never>(() => {});
      },
      commands: async () => ["sleep"],
      signal: () => {},
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { captures, gateway, host, log } = harness(oneTurn, {
      engines,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 500 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => log.includes("worker.idle.background_grace"));
    stalled = true;
    // The idle exit's own check is the scan that waits.
    await eventually(() => entered > 0);

    const drainedAt = performance.now();
    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(performance.now() - drainedAt).toBeLessThan(4_000);
    // Nothing is known of the tree, so nothing is captured as if it were quiet.
    expect(captures).toEqual([{ status: "rejected", kind: "turn_end" }]);
    expect(gateway.releases).toHaveLength(1);
  });

  test("a scan the drain budget cut short is not read as a quiet run, so no capture starts after the worker gave up", async () => {
    let stalled = false;
    let entered = 0;
    const engines: EngineExitWatch = {
      descendants: () => {
        if (!stalled) return Promise.resolve([4243]);
        entered += 1;
        return new Promise<never>(() => {});
      },
      commands: async () => ["sleep"],
      signal: () => {},
      exited: async () => true,
      running: [],
      kill() {},
    };
    let leases = 0;
    const { captures, gateway, host } = harness(oneTurn, {
      engines,
      timeouts: { drainTimeoutMs: 300, idleTimeoutMs: 60_000 },
      wrapRun: (run) =>
        new Proxy(run, {
          get(target, key, receiver) {
            if (key === "leaseCheckpoint") leases += 1;
            const value = Reflect.get(target, key, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    // The between-turns check now waits on a scan that never answers.
    stalled = true;
    await eventually(() => entered > 0);

    host.drain("received SIGTERM");
    const summary = await loop;
    await Bun.sleep(50);

    expect(summary.outcome).toBe("drained");
    // The turn's own capture only: none was begun after the budget ran out.
    expect(leases).toBe(1);
    expect(captures).toEqual([{ status: "rejected", kind: "turn_end" }]);
    expect(gateway.checkpointCommits).toEqual([]);
  });

  test("a scan that stalls after SIGTERM is cut at the signal window, not left to hold the drain's budget", async () => {
    const signals: string[] = [];
    // SIGTERM is ignored, and every scan after it never answers.
    const engines: EngineExitWatch = {
      descendants: () =>
        signals.length > 0
          ? new Promise<never>(() => {})
          : Promise.resolve([4243]),
      commands: async () => ["node"],
      signal: (_pids, signal) => {
        signals.push(signal);
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { gateway, host, log } = harness(oneTurn, {
      engines,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 3_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => log.includes("worker.idle.background_grace"));

    const drainedAt = performance.now();
    host.drain("received SIGTERM");
    await eventually(() => log.includes("worker.idle.background_stopped"));
    const stoppedAfter = performance.now() - drainedAt;
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    // Two signal windows (200 ms each here), not the drain's 3 s budget.
    expect(stoppedAfter).toBeLessThan(1_500);
    // What is under the run is not known, so nothing is killed blind.
    expect(signals).toEqual(["SIGTERM"]);
    expect(gateway.releases).toHaveLength(1);
  });

  test("a quiet probe that does not answer is cut at the settle window, leaving the drain's capture its time", async () => {
    const work = oneProcess();
    let hung = false;
    const { gateway, host, log } = harness(oneTurn, {
      engines: work.engines,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { drainTimeoutMs: 3_000 },
      wrapRun: (run) =>
        new Proxy(run, {
          get(target, key, receiver) {
            if (key === "prepareCheckpoint") {
              return (...args: Parameters<AgentRun["prepareCheckpoint"]>) => {
                // The first probe of the drain's own pass.
                if (log.includes("worker.drain.capture_owed") && !hung) {
                  hung = true;
                  return new Promise<never>(() => {});
                }
                return target.prepareCheckpoint(...args);
              };
            }
            const value = Reflect.get(target, key, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => log.includes("worker.idle.background_grace"));

    const drainedAt = performance.now();
    host.drain("received SIGTERM");
    await eventually(() => gateway.checkpointCommits.length === 1);
    const committedAfter = performance.now() - drainedAt;
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(hung).toBe(true);
    // The settle window (200 ms here), not the drain's 3 s budget.
    expect(committedAfter).toBeLessThan(2_000);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
  });
});

/**
 * A port that takes the files under `root` as they are when the capture
 * runs, the way a checkpoint bundles the workspace, kept by revision.
 */
function snapshotPort(
  gateway: FakeWorkerGateway,
  root: string,
  refusal?: CaptureRefusal,
) {
  const captures: Capture[] = [];
  const snapshots = new Map<number, Record<string, string>>();
  const port: WorkerCheckpointPort = {
    restorePlan: async () => ({ mode: "new" }),
    capture: async (preparation, context) => {
      captures.push({
        status: preparation.status,
        kind: context.captureKind ?? "turn_end",
      });
      if (preparation.status !== "ready") {
        context.refused?.({
          reason: preparation.reason,
          infrastructure: false,
        });
        return null;
      }
      if (refusal !== undefined) {
        context.refused?.(refusal);
        return null;
      }
      const files: Record<string, string> = {};
      for (const name of await readdir(root)) {
        files[name] = await readFile(join(root, name), "utf8");
      }
      const revision = (gateway.checkpointRevision ?? -1) + 1;
      snapshots.set(revision, files);
      return {
        revision,
        manifest_ref: `checkpoints/${revision}.json`,
        manifest_sha256: "a".repeat(64),
      };
    },
  };
  return { captures, port, snapshots };
}

/** A background server that writes its log, and one line more as it is stopped. */
function loggingServer(path: string) {
  const signals: Array<[string, number[]]> = [];
  let alive = [4243];
  const engines: EngineExitWatch = {
    descendants: async () => alive,
    commands: async () => ["dev-server"],
    signal: (pids, signal) => {
      signals.push([signal, [...pids]]);
      appendFileSync(path, "stopped\n");
      alive = [];
    },
    exited: async () => true,
    running: [],
    kill() {},
  };
  return { engines, signals };
}

describe("WorkerHost told the budget is spent with background work running", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "spent-budget-"));
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  test("stops it even when set to wait it out, captures what it wrote, then goes", async () => {
    const serverLog = join(root, "server.log");
    await writeFile(serverLog, "listening\n");
    const work = loggingServer(serverLog);
    let snapshot: ReturnType<typeof snapshotPort> | undefined;
    const { gateway, host, log } = harness(oneTurn, {
      // Neither clock comes due: only the budget answer ends this.
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 60_000,
        afterIdleGrace: "wait",
      },
      timeouts: { idleTimeoutMs: 60_000 },
      engines: work.engines,
      port: (fake) => {
        snapshot = snapshotPort(fake, root);
        return snapshot.port;
      },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    // Written after the turn's own capture, which the running server refused.
    await appendFile(serverLog, "GET / 200\n");

    gateway.overBudget = true;
    const summary = await loop;

    expect(summary.reason).toContain("BUDGET_EXCEEDED");
    expect(work.signals).toEqual([["SIGTERM", [4243]]]);
    expect(log).toContain("worker.idle.background_stopped");
    expect(snapshot?.captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
    // The checkpoint holds the server's writes, its last one at the stop too.
    expect(snapshot?.snapshots.get(0)).toEqual({
      "server.log": "listening\nGET / 200\nstopped\n",
    });
  });
});

describe("WorkerHost told to interrupt a turn with background work running", () => {
  const interruptible: ScriptedStep[] = [
    { type: "await-input" },
    { type: "delay", delayMs: 60_000 },
    { type: "emit", message: resultMessage(SESSION_ID, 1) },
    { type: "await-input" },
    { type: "emit", message: resultMessage(SESSION_ID, 2) },
    { type: "await-input" },
  ];

  /** `alive` ends at the first signal, or never. */
  async function interrupted(
    ends: boolean,
    gateway: FakeWorkerGateway = new FakeWorkerGateway(),
  ) {
    const order: string[] = [];
    let alive = [4243];
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["npm"],
      signal: (_pids, signal) => {
        order.push(signal);
        if (ends) alive = [];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const run = harness(interruptible, {
      engines,
      gateway,
      wrapRun: withTaskStop((which) => order.push(which), 1),
    });
    const { host, runtime } = run;
    gateway.enqueue("start a server, then wait");
    gateway.enqueue("go on");
    const loop = host.runLoop();
    await eventually(() => runtime.inputs.length === 1);
    gateway.interrupt("1");
    return { ...run, order, summary: await loop };
  }

  test("ends the work, saves the turn, says so, and takes the next one", async () => {
    const { captures, gateway, order, summary } = await interrupted(true);

    expect(order).toEqual(["shells", "subagents", "SIGTERM"]);
    expect(captures.slice(0, 2)).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "turn_end" },
    ]);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    expect(summary.turns.map(({ status }) => status)).toEqual([
      "interrupted",
      "completed",
    ]);
    expect(
      gateway.events
        .map((event) => event.data as Record<string, unknown>)
        .filter((data) => data.subtype === "background_tasks_stopped"),
    ).toEqual([
      {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["npm", "subagent"],
        reason: "turn_interrupted",
      },
    ]);
  }, 20_000);

  test("asks for the next input only once the notice is stored", async () => {
    const gateway = new FakeWorkerGateway();
    const append = gateway.appendEvents.bind(gateway);
    const nextInput = gateway.nextInput.bind(gateway);
    const order: string[] = [];
    Object.assign(gateway, {
      appendEvents: async (request: Parameters<typeof append>[0]) => {
        const notice = request.events.some(
          ({ data }) =>
            (data as Record<string, unknown>).subtype ===
            "background_tasks_stopped",
        );
        if (notice) await Bun.sleep(100);
        const answer = await append(request);
        if (notice) order.push("notice stored");
        return answer;
      },
      nextInput: async (request: Parameters<typeof nextInput>[0]) => {
        order.push("input asked for");
        return await nextInput(request);
      },
    });

    await interrupted(true, gateway);

    expect(order.slice(0, 3)).toEqual([
      "input asked for",
      "notice stored",
      "input asked for",
    ]);
  }, 20_000);

  test("work that outlives the signals leaves the turn to recovery", async () => {
    const { order, summary } = await interrupted(false);

    expect(order).toEqual(["shells", "subagents", "SIGTERM", "SIGKILL"]);
    expect(summary.turns).toEqual([
      {
        turnId: "1",
        status: "outcome_unknown",
        reason: "interrupt_checkpoint_unavailable",
      },
    ]);
  }, 20_000);
});

describe("WorkerHost the scheduler asks to stop while it owes the last turn a checkpoint", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "asked-drain-"));
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function asked(
    work: { engines: EngineExitWatch } | undefined,
    refusal?: CaptureRefusal,
  ) {
    const gateway = new FakeWorkerGateway();
    let snapshot: ReturnType<typeof snapshotPort> | undefined;
    const made = harness(oneTurn, {
      gateway,
      ...(work === undefined ? {} : { engines: work.engines }),
      port: (fake) => {
        snapshot = snapshotPort(fake, root, refusal);
        return snapshot.port;
      },
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      timeouts: { idleTimeoutMs: 60_000 },
    });
    if (snapshot === undefined) throw new Error("the port was not made");
    return { ...made, snapshot };
  }

  test("a drain the scheduler asks of an idle worker with background work running stops it, captures what it wrote, then goes", async () => {
    const serverLog = join(root, "server.log");
    await writeFile(serverLog, "listening\n");
    const work = loggingServer(serverLog);
    const { entries, gateway, host, snapshot } = asked(work);
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    // Written after the turn's own capture, which the running server refused.
    await appendFile(serverLog, "GET / 200\n");

    gateway.requestDrain();
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(summary.reason).toContain("no more input");
    expect(work.signals).toEqual([["SIGTERM", [4243]]]);
    expect(entries).toContainEqual({
      event: "worker.drain.capture_owed",
      fields: { turn_id: "1", processes: 1, asked_by: "gateway" },
    });
    expect(fieldsOf(entries, "worker.drain.capture_owed_settled")).toEqual([
      drainCaptureSettled("gateway", "captured"),
    ]);
    expect(fieldsOf(entries, "worker.stopped")).toEqual([
      stopCounted("idle", "drain_requested"),
    ]);
    expect(
      gateway.events
        .filter((event) => event.event === "system")
        .map((event) => event.data),
    ).toContainEqual({
      type: "system",
      subtype: "background_tasks_stopped",
      commands: ["dev-server"],
    });
    expect(snapshot.captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(
      gateway.checkpointCommits.map((commit) => [
        commit.turn_id,
        commit.checkpoint.revision,
      ]),
    ).toEqual([["1", 0]]);
    // The checkpoint holds the server's writes, its last one at the stop too.
    expect(snapshot.snapshots.get(0)).toEqual({
      "server.log": "listening\nGET / 200\nstopped\n",
    });
    expect(gateway.calls.lastIndexOf("commitCheckpoint")).toBeLessThan(
      gateway.calls.indexOf("release"),
    );
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      undefined,
    ]);
  });

  test("a drain the scheduler asks after a covered turn takes no capture and goes at once", async () => {
    const { entries, gateway, host, snapshot } = asked(undefined);
    gateway.enqueue("say hi");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.requestDrain();
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(summary.reason).toContain("no more input");
    expect(entries.map((entry) => entry.event)).not.toContain(
      "worker.drain.capture_owed",
    );
    expect(snapshot.captures).toEqual([{ status: "ready", kind: "turn_end" }]);
    expect(gateway.checkpointCommits).toEqual([]);
    expect(gateway.releases).toHaveLength(1);
  });

  test("a drain the scheduler asks whose capture fails still goes, held by no retry", async () => {
    const serverLog = join(root, "server.log");
    await writeFile(serverLog, "listening\n");
    const work = loggingServer(serverLog);
    const { gateway, host, log, snapshot } = asked(work, INFRASTRUCTURE);
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.requestDrain();
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(work.signals).toEqual([["SIGTERM", [4243]]]);
    // Tried once: the scheduler already found the last turn covered, and
    // no further input will come to this attempt.
    expect(snapshot.captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits).toEqual([]);
    expect(log).not.toContain("worker.idle.stop_blocked");
    expect(gateway.releases).toHaveLength(1);
  });

  test("a SIGTERM that comes while a drain the scheduler asked is stopping the work hands on to the signal's drain, which stops what is left, announces it once and captures", async () => {
    const signals: string[] = [];
    let alive = [4243];
    // SIGTERM is ignored; only SIGKILL ends it.
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["node"],
      signal: (_pids, signal) => {
        signals.push(signal);
        if (signal === "SIGKILL") alive = [];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { captures, gateway, host } = harness(oneTurn, {
      engines,
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 60_000,
        stopSignalWaitMs: 300,
      },
      timeouts: { drainTimeoutMs: 5_000, idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.requestDrain();
    await eventually(() => signals.length === 1);

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(signals[0]).toBe("SIGTERM");
    expect(signals).toContain("SIGKILL");
    expect(
      gateway.events.filter(
        (event) =>
          event.event === "system" &&
          (event.data as { subtype?: string }).subtype ===
            "background_tasks_stopped",
      ),
    ).toHaveLength(1);
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      "drain",
    ]);
  });
});

describe("WorkerHost with a repository's start servers running", () => {
  const UNKILLABLE = "no signal ends it";
  /**
   * Background shells by command, one process each. The engine's stop ends a
   * shell and its process; a signal ends any process.
   */
  function shells(...commands: string[]) {
    let live = commands.map((command, index) => ({
      id: `task_${index + 1}`,
      command,
      pid: index + 1,
    }));
    // Processes under the run that no background task of the engine's holds.
    let others: { command: string; pid: number }[] = [];
    const stopped: string[] = [];
    const signals: number[] = [];
    // Processes of a stopped task that have not exited yet.
    let dying: { command: string; pid: number }[] = [];
    const slow: { lingerMs: number; onStop?: () => void } = { lingerMs: 0 };
    const all = () => [...live, ...others, ...dying];
    const engines: EngineExitWatch = {
      descendants: async () => all().map(({ pid }) => pid),
      outsideTasks: async (pids, tasks, roots = []) =>
        pids.filter(
          (pid) =>
            !roots.includes(pid) &&
            !live.some((s) => s.pid === pid && tasks.includes(s.id)),
        ),
      commands: async (pids) =>
        all()
          .filter((s) => pids.includes(s.pid))
          .map((s) => s.command),
      signal: (pids) => {
        signals.push(...pids);
        live = live.filter((s) => !pids.includes(s.pid));
        others = others.filter(
          (s) => !pids.includes(s.pid) || s.command === UNKILLABLE,
        );
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const wrapRun = (run: AgentRun): AgentRun =>
      new Proxy(run, {
        get(target, key, receiver) {
          if (key === "backgroundTasks") {
            return () => live.map(({ id, command }) => ({ id, command }));
          }
          if (key === "stopShellTasks") {
            return async (only?: (command: string) => boolean) => {
              const ends = live.filter((s) => only?.(s.command) ?? true);
              stopped.push(...ends.map((s) => s.command));
              live = live.filter((s) => !ends.includes(s));
              if (slow.lingerMs > 0) {
                dying = ends;
                setTimeout(() => {
                  dying = [];
                }, slow.lingerMs);
              }
              slow.onStop?.();
            };
          }
          if (key === "stopTasks") {
            return async (ids: readonly string[]) => {
              const ends = live.filter((s) => ids.includes(s.id));
              stopped.push(...ends.map((s) => s.command));
              live = live.filter((s) => !ends.includes(s));
              if (slow.lingerMs > 0) {
                dying = ends;
                setTimeout(() => {
                  dying = [];
                }, slow.lingerMs);
              }
            };
          }
          const value = Reflect.get(target, key, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    const orphan = (command: string) =>
      others.push({ command, pid: 100 + others.length });
    const start = (command: string) =>
      live.push({ id: `task_${command}`, command, pid: 50 + live.length });
    return { engines, wrapRun, stopped, signals, orphan, slow, start };
  }

  function started(
    work: ReturnType<typeof shells>,
    overrides: NonNullable<Parameters<typeof harness>[1]> = {},
  ) {
    const built = harness(oneTurn, {
      engines: work.engines,
      wrapRun: work.wrapRun,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
      ...overrides,
    });
    built.gateway.startCommands = ["bun dev"];
    built.gateway.enqueue("start the dev server");
    return built;
  }

  const notices = (gateway: FakeWorkerGateway) =>
    gateway.events
      .map((event) => event.data as Record<string, unknown>)
      .filter((data) => data.subtype === "background_tasks_stopped");

  test("goes at the idle timeout as a session without them does, saying nothing", async () => {
    const work = shells("bun dev > /tmp/dev.log 2>&1");
    const { captures, gateway, host, log } = started(work);

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(work.stopped).toEqual(["bun dev > /tmp/dev.log 2>&1"]);
    expect(work.signals).toEqual([]);
    expect(log).not.toContain("worker.idle.background_grace");
    expect(notices(gateway)).toEqual([]);
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
  });

  test("stays on with them until a short wait's hold ends, then stops them, captures and goes", async () => {
    const work = shells("bun dev");
    const { captures, gateway, host, log } = started(work);
    const until = Date.now() + 1_500;
    gateway.holdUntil = new Date(until).toISOString();
    let stoppedAt = 0;
    work.slow.onStop = () => {
      stoppedAt = Date.now();
    };

    expect((await host.runLoop()).outcome).toBe("idle");

    expect(stoppedAt).toBeGreaterThanOrEqual(until);
    expect(work.stopped).toEqual(["bun dev"]);
    expect(log).not.toContain("worker.idle.background_grace");
    expect(notices(gateway)).toEqual([]);
    expect(captures.at(-1)).toEqual({
      status: "ready",
      kind: "before_idle_exit",
    });
  });

  test("[보안] what an earlier turn left running is stopped while the next one runs on, and nothing that one started", async () => {
    const work = shells("bun test");
    work.orphan("nohup-job");
    const gateway = new FakeWorkerGateway();
    const { host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
        { type: "delay", delayMs: 400 },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
      ],
      {
        gateway,
        engines: work.engines,
        wrapRun: work.wrapRun,
        timeouts: { heartbeatIntervalMs: 10, idleTimeoutMs: 60_000 },
        outsideTurnCheckpoint: {
          idleBackgroundGraceMs: 60_000,
          stopSignalWaitMs: 30,
        },
      },
    );
    gateway.enqueue("run the tests in the background");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.enqueue("and something else");
    await eventually(() => runtime.inputs.length === 2);
    work.start("bun build");
    work.orphan("its-own");

    gateway.stopWorkOf = ["1"];
    await eventually(() => notices(gateway).length > 0);

    expect(gateway.finalized).toHaveLength(1);
    expect(work.stopped).toEqual(["bun test"]);
    expect(work.signals).toEqual([100]);
    expect(notices(gateway)).toMatchObject([
      { commands: ["bun test", "nohup-job"], reason: "asker_gone" },
    ]);
    await eventually(() => gateway.finalized.length === 2);
    expect(gateway.finalized[1]?.terminal.status).toBe("completed");
    // Told again with every beat, it stops nothing twice.
    expect(notices(gateway)).toHaveLength(1);
    host.drain("the test is over");
    await loop;
  });

  test("a pause parks a waiting turn once the work an earlier turn left running has been stopped and is gone, and nothing started after the resume is stopped", async () => {
    const work = shells("bun test");
    // Longer than a capture waits for a process to go.
    work.slow.lingerMs = 1_300;
    const gateway = new FakeWorkerGateway();
    const { host, log, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
        {
          type: "permissions",
          requests: [
            {
              input: { command: "ls" },
              requestId: "req-ls",
              tool: "Bash",
              toolUseId: "toolu_ls",
            },
          ],
        },
        { type: "await-input" },
        { type: "await-input" },
      ],
      {
        gateway,
        engines: work.engines,
        // As the engine's ledger answers while a background task runs.
        wrapRun: (run) =>
          new Proxy(work.wrapRun(run), {
            get(target, key) {
              const value = Reflect.get(target, key);
              if (key !== "parkable") return value;
              return () =>
                target.backgroundTasks?.().length
                  ? { ok: false, reason: "tool_executing", background: true }
                  : value();
            },
          }),
        timeouts: {
          heartbeatIntervalMs: 10,
          idleTimeoutMs: 60_000,
          questionTimeoutMs: 30_000,
        },
        outsideTurnCheckpoint: {
          idleBackgroundGraceMs: 60_000,
          stopSignalWaitMs: 5_000,
        },
      },
    );
    // The resume comes while the parked turn is being saved.
    const finalize = gateway.finalize.bind(gateway);
    gateway.finalize = async (request) => {
      const response = await finalize(request);
      if (request.turn_id === "2") {
        gateway.control = null;
        gateway.pauseRefusal = new WorkerGatewayRequestError(
          409,
          "REQUEST_STALE",
          "The pause this release answers is no longer the session's open one",
          false,
        );
      }
      return response;
    };
    gateway.enqueue("run the tests in the background");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.enqueue("list the files");
    await eventually(() => gateway.questions().length === 1);

    gateway.control = {
      control_id: "0b6f7d1e-6a55-4c1e-9d59-2f7ad3a4c0aa",
      kind: "pause",
      target_turn_id: null,
      issued_at: "2026-10-27T00:00:00.000Z",
    };
    await Bun.sleep(100);
    expect(log).not.toContain("worker.turn.parking");
    expect(work.stopped).toEqual([]);

    gateway.stopWorkOf = ["1"];
    await eventually(() => gateway.finalized.length === 2);
    expect(work.stopped).toEqual(["bun test"]);
    expect(gateway.finalized[1]).toMatchObject({
      turn_id: "2",
      terminal: { status: "interrupted", reason: "input_wait_parked" },
      checkpoint: { revision: expect.any(Number) },
    });

    gateway.enqueue("and something else");
    await eventually(() => runtime.inputs.length === 3);
    expect(log).toContain("worker.pause.withdrawn");
    work.start("bun build");
    work.orphan("its-own");
    gateway.stopWorkOf = ["1", "2"];
    await Bun.sleep(100);

    expect(work.stopped).toEqual(["bun test"]);
    expect(work.signals).toEqual([1]);
    expect(notices(gateway)).toMatchObject([
      { commands: ["bun test"], reason: "asker_gone" },
    ]);
    expect(gateway.finalized).toHaveLength(2);
    host.drain("the test is over");
    await loop;
  });

  test("a pause refused for want of its last save tries the save again, and commits once it lands", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.pauseRefusal = new WorkerGatewayRequestError(
      409,
      "CHECKPOINT_UNAVAILABLE",
      "The pause cannot commit yet (checkpoint_unavailable); keep the lease",
      false,
    );
    const commit = gateway.commitCheckpoint.bind(gateway);
    gateway.commitCheckpoint = async (request) => {
      const response = await commit(request);
      gateway.pauseRefusal = undefined;
      return response;
    };
    const { captures, host, log } = harness(twoTurns, {
      gateway,
      // The turn's own, the one before the release, and one more while held.
      failures: [INFRASTRUCTURE, INFRASTRUCTURE, INFRASTRUCTURE],
      timeouts: { heartbeatIntervalMs: 5, idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("write a file");
    gateway.control = {
      control_id: "0b6f7d1e-6a55-4c1e-9d59-2f7ad3a4c0ab",
      kind: "pause",
      target_turn_id: null,
      issued_at: "2026-10-27T00:00:00.000Z",
    };

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("paused");
    expect(log).toContain("worker.pause.blocked");
    expect(captures.at(-1)).toEqual({ status: "ready", kind: "between_turns" });
    expect(gateway.checkpointCommits.map((sent) => sent.turn_id)).toEqual([
      "1",
    ]);
  });

  test("what no signal ends is signalled again with the next beats, and said to be stopped once", async () => {
    const work = shells();
    work.orphan(UNKILLABLE);
    const gateway = new FakeWorkerGateway();
    const { host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
        { type: "await-input" },
      ],
      {
        gateway,
        engines: work.engines,
        wrapRun: work.wrapRun,
        timeouts: { heartbeatIntervalMs: 10, idleTimeoutMs: 60_000 },
        outsideTurnCheckpoint: {
          idleBackgroundGraceMs: 60_000,
          stopSignalWaitMs: 30,
        },
      },
    );
    gateway.enqueue("run it in the background");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.enqueue("and something else");
    await eventually(() => runtime.inputs.length === 2);

    gateway.stopWorkOf = ["1"];
    // SIGTERM and SIGKILL, three times over.
    await eventually(() => work.signals.length >= 6);
    expect(notices(gateway)).toMatchObject([
      { commands: [UNKILLABLE], reason: "asker_gone" },
    ]);
    gateway.stopWorkOf = undefined;
    host.drain("the test is over");
    await loop;
  });

  test("leaves them while the agent's own work runs, and names only that work when a seat is wanted", async () => {
    const work = shells("bun dev", "bun test");
    const { gateway, host, log } = started(work);
    const loop = host.runLoop();

    await untilLogged(log, "worker.idle.background_grace");
    expect(work.stopped).toEqual([]);
    gateway.askBackgroundStop();

    expect((await loop).outcome).toBe("idle");
    expect(work.stopped).toEqual(["bun dev", "bun test"]);
    expect(notices(gateway)).toMatchObject([{ commands: ["bun test"] }]);
  });

  test("gives a seat without a notice when only they run", async () => {
    const work = shells("bun dev");
    const { gateway, host } = started(work, {
      timeouts: { idleTimeoutMs: 60_000 },
    });
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.askBackgroundStop();

    expect((await loop).reason).toContain("waiting turn");
    expect(work.stopped).toEqual(["bun dev"]);
    expect(notices(gateway)).toEqual([]);
  });

  test.each([
    ["only they run", ["bun dev"], []],
    [
      "the agent's own work runs too",
      ["bun dev", "bun test"],
      [{ commands: ["bun test"], reason: "worker_change" }],
    ],
  ] as const)(
    "go for a new worker as for a seat, unnamed, when %s",
    async (_when, commands, named) => {
      const work = shells(...commands);
      const { gateway, host } = started(work, {
        timeouts: { idleTimeoutMs: 60_000 },
      });
      const loop = host.runLoop();
      await eventually(() => gateway.finalized.length === 1);

      gateway.askBackgroundStop({ stop_background_for: "worker_change" });

      expect((await loop).reason).toContain("new worker");
      expect(work.stopped).toEqual([...commands]);
      expect(notices(gateway)).toHaveLength(named.length);
      expect(notices(gateway)).toMatchObject([...named]);
    },
  );

  test("stays on when the capture after the stop fails, and goes once one lands", async () => {
    const work = shells("bun dev");
    const { gateway, host, log } = started(work, { failures: [REFUSED] });

    expect((await host.runLoop()).outcome).toBe("idle");
    expect(log).toContain("worker.idle.stop_blocked");
    expect(work.stopped).toEqual(["bun dev"]);
    expect(gateway.checkpointCommits.map((c) => c.turn_id)).toEqual(["1"]);
    expect(notices(gateway)).toEqual([]);
  });

  test("waits out a stopped server that is slow to exit, with no grace for it", async () => {
    const work = shells("bun dev");
    work.slow.lingerMs = 150;
    const { host, log } = started(work, {
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 60_000,
        stopSignalWaitMs: 20,
        settleWaitMs: 2_000,
      },
    });

    expect((await host.runLoop()).outcome).toBe("idle");
    expect(log).not.toContain("worker.idle.background_grace");
  });

  test("leaves the capture to a drain that comes while they are being stopped", async () => {
    const work = shells("bun dev");
    const { host, log } = started(work);
    work.slow.onStop = () => host.drain("received SIGTERM");

    expect((await host.runLoop()).outcome).toBe("drained");
    expect(log).toContain("worker.drain.capture_owed");
  });

  test("a drain stops them without a notice", async () => {
    const work = shells("bun dev");
    const { gateway, host } = started(work, {
      timeouts: { idleTimeoutMs: 60_000 },
    });
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    host.drain("received SIGTERM");
    await loop;

    expect(work.stopped).toEqual(["bun dev"]);
    expect(notices(gateway)).toEqual([]);
  });

  test("a server still dying is not named beside the agent's work", async () => {
    const work = shells("bun dev", "bun test");
    work.slow.lingerMs = 150;
    const { gateway, host } = started(work, {
      timeouts: { idleTimeoutMs: 60_000 },
    });
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.askBackgroundStop();
    await loop;

    expect(notices(gateway)).toMatchObject([{ commands: ["bun test"] }]);
  });

  test("leaves them running while another process is under the run", async () => {
    const work = shells("bun dev");
    work.orphan("node");
    const { gateway, host, log } = started(work);
    const loop = host.runLoop();

    await untilLogged(log, "worker.idle.background_grace");
    await Bun.sleep(50);
    expect(work.stopped).toEqual([]);
    gateway.askBackgroundStop();

    expect((await loop).outcome).toBe("idle");
    expect(work.stopped).toEqual(["bun dev"]);
    expect(notices(gateway)).toMatchObject([{ commands: ["node"] }]);
  });

  const threeTurns: ScriptedStep[] = [
    ...twoTurns,
    { type: "emit", message: resultMessage(SESSION_ID, 3) },
    { type: "await-input" },
  ];
  const restart = (command: string) =>
    expect.stringMatching(
      new RegExp(
        `^The repository's start servers were stopped[^]*\n- ${command}\n\n`,
      ),
    );

  test("tells the next turn of this worker to start them again, once", async () => {
    const work = shells("cd app && bun dev");
    const { gateway, host, log, runtime } = harness(threeTurns, {
      engines: work.engines,
      wrapRun: work.wrapRun,
      failures: [REFUSED],
      timeouts: { idleTimeoutMs: 60_000 },
    });
    gateway.startCommands = ["bun dev"];
    gateway.enqueue("start the dev server");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.askBackgroundStop();
    await untilLogged(log, "worker.idle.stop_blocked");

    gateway.enqueue("go on");
    await eventually(() => gateway.finalized.length === 2);
    gateway.enqueue("and again");
    await eventually(() => gateway.finalized.length === 3);
    gateway.requestDrain();
    await loop;

    expect(runtime.inputs.map((input) => input.message)).toEqual([
      "start the dev server",
      restart("cd app && bun dev"),
      "and again",
    ]);
  });

  test("a turn a person stops takes them with it, and the next one is told to start them again", async () => {
    const work = shells("bun dev");
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "delay", delayMs: 60_000 },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
      ],
      { engines: work.engines, wrapRun: work.wrapRun },
    );
    gateway.startCommands = ["bun dev"];
    gateway.enqueue("start the dev server");
    gateway.enqueue("go on");
    const loop = host.runLoop();
    await eventually(() => runtime.inputs.length === 1);
    gateway.interrupt("1");

    expect((await loop).turns.map(({ status }) => status)).toEqual([
      "interrupted",
      "completed",
    ]);
    expect(work.stopped).toEqual(["bun dev"]);
    expect(runtime.inputs.map((input) => input.message)).toEqual([
      "start the dev server",
      restart("bun dev"),
    ]);
  }, 20_000);

  test("leaves input that comes during the capture after the stop to a new worker, which is told the commands anew", async () => {
    const work = shells("bun dev");
    const { captures, gateway, host, runtime } = harness(twoTurns, {
      engines: work.engines,
      wrapRun: work.wrapRun,
      captureMs: 200,
    });
    gateway.startCommands = ["bun dev"];
    gateway.enqueue("start the dev server");
    const loop = host.runLoop();
    await eventually(() => captures.length === 2);
    gateway.enqueue("go on");

    expect((await loop).outcome).toBe("idle");

    expect(runtime.inputs).toHaveLength(1);
    expect(gateway.releases).toHaveLength(1);
  });

  test.each([
    ["has ended", 0, "seal-nonce"],
    ["will not die", 30_000, undefined],
  ])(
    "leaves its disk stamped on the way out only once a stopped server %s",
    async (_, lingerMs, stamped) => {
      const root = await mkdtemp(join(tmpdir(), "seal-start-"));
      await mkdir(join(root, ".git"));
      const work = shells("bun dev");
      work.slow.lingerMs = lingerMs;
      const gateway = new FakeWorkerGateway();
      Object.assign(gateway, {
        workspaceStamp: async () => ({ nonce: "seal-nonce" }),
      });
      try {
        const { host } = started(work, {
          engines: {
            ...work.engines,
            alone: async () =>
              (await work.engines.descendants?.())?.length === 0,
          },
          gateway,
          outsideTurnCheckpoint: { stopSignalWaitMs: 20 },
          timeouts: { idleTimeoutMs: 60_000 },
          port: (held) => ({
            ...namingPort(held).port,
            workspaceSeal: async () => ({
              revision: 0,
              manifest_sha256: "a".repeat(64),
              fingerprint: "d".repeat(64),
            }),
          }),
          sealRoot: root,
        });

        const loop = host.runLoop();
        await eventually(() => gateway.finalized.length === 1);
        host.drain("received SIGTERM");

        expect((await loop).outcome).toBe("drained");
        expect(work.stopped).toEqual(["bun dev"]);
        expect(
          await readFile(
            join(root, ".git", "werft-workspace-stamp"),
            "utf8",
          ).catch(() => undefined),
        ).toBe(stamped);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );

  test("a command no start line names keeps the grace", async () => {
    const work = shells("bun dev && bun test");
    const { host, log } = started(work, {
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 300 },
    });

    expect((await host.runLoop()).outcome).toBe("idle");
    expect(log).toContain("worker.idle.background_grace");
    expect(work.stopped).toEqual([]);
  });
});

describe("WorkerHost asked to stop its background work for a person waiting for the slot", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "seat-handover-"));
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  // Neither the idle timeout nor the background grace comes due in a test:
  // only the gateway's answer can stop the work.
  const unhurried = {
    outsideTurnCheckpoint: { idleBackgroundGraceMs: 60_000 },
    timeouts: { idleTimeoutMs: 60_000 },
  };

  function stoppedNotices(gateway: FakeWorkerGateway) {
    return gateway.events
      .filter((event) => event.event === "system")
      .map((event) => event.data as Record<string, unknown>)
      .filter((data) => data.subtype === "background_tasks_stopped");
  }

  /** Background work that ends only when it is signalled. */
  function running() {
    const work: {
      alive: number[];
      signals: string[];
      engines: EngineExitWatch;
    } = {
      alive: [4243],
      signals: [],
      engines: {
        descendants: async () => work.alive,
        commands: async () => ["npm"],
        signal: (_pids, signal) => {
          work.signals.push(signal);
          work.alive = [];
        },
        exited: async () => true,
        running: [],
        kill() {},
      },
    };
    return work;
  }

  test("an idle worker stops the work at once, says why, captures what it wrote, and gives the slot back", async () => {
    const serverLog = join(root, "server.log");
    await writeFile(serverLog, "listening\n");
    const work = loggingServer(serverLog);
    let snapshot: ReturnType<typeof snapshotPort> | undefined;
    // Whether the engine was told to stop its tasks, and how many signals
    // had gone out by then.
    const told: Array<[string, number]> = [];
    const { gateway, host, log } = harness(oneTurn, {
      ...unhurried,
      engines: work.engines,
      wrapRun: withTaskStop((which) => told.push([which, work.signals.length])),
      port: (fake) => {
        snapshot = snapshotPort(fake, root);
        return snapshot.port;
      },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    await appendFile(serverLog, "GET / 200\n");

    gateway.askBackgroundStop();
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(summary.reason).toContain("waiting turn");
    // Once, and before any signal reached the work behind the engine's back.
    expect(told).toEqual([
      ["shells", 0],
      ["subagents", 0],
    ]);
    expect(work.signals).toEqual([["SIGTERM", [4243]]]);
    expect(log).not.toContain("worker.idle.background_grace");
    // It gave its slot up: nothing is counted as kept.
    expect(log).not.toContain("worker.handover.kept");
    expect(stoppedNotices(gateway)).toEqual([
      {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["dev-server"],
        reason: "seat_handover",
      },
    ]);
    expect(snapshot?.captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(snapshot?.snapshots.get(0)).toEqual({
      "server.log": "listening\nGET / 200\nstopped\n",
    });
    expect(gateway.calls.lastIndexOf("commitCheckpoint")).toBeLessThan(
      gateway.calls.indexOf("release"),
    );
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      undefined,
    ]);
  });

  test.each([
    [
      "to go for a new one",
      { stop_background_for: "worker_change" },
      "worker_change",
      "new worker",
      "stop",
    ],
    // A worker set to wait its background work out stops it for a person.
    [
      "to stop by a person",
      { stopped_by_person: true },
      "turn_interrupted",
      "by a person",
      "wait",
    ],
  ] as const)(
    "a worker asked %s stops the work, says so, captures, and leaves the way an idle one does",
    async (_asked, stop, reason, why, afterIdleGrace) => {
      const work = running();
      const { captures, gateway, host } = harness(oneTurn, {
        ...unhurried,
        outsideTurnCheckpoint: {
          ...unhurried.outsideTurnCheckpoint,
          afterIdleGrace,
        },
        engines: work.engines,
        wrapRun: withTaskStop((which) => work.signals.push(which)),
      });
      gateway.enqueue("start a dev server and leave it");
      const loop = host.runLoop();
      await eventually(() => gateway.finalized.length === 1);

      gateway.askBackgroundStop(stop);
      const summary = await loop;

      expect(summary.outcome).toBe("idle");
      expect(summary.reason).toContain(why);
      expect(work.signals).toEqual(["shells", "subagents", "SIGTERM"]);
      expect(stoppedNotices(gateway).map((notice) => notice.reason)).toEqual([
        reason,
      ]);
      expect(captures.at(-1)?.kind).toBe("before_idle_exit");
      expect(gateway.releases).toHaveLength(1);
    },
  );

  // The engine's own subagent is no process: a signal does not reach it, and
  // it holds the capture back until the engine stops it.
  test.each([
    [
      "a new worker",
      { stop_background_for: "worker_change" },
      ["shells", "subagents"],
      [["subagent"]],
    ],
    ["someone waiting", undefined, ["shells", "subagents"], [["subagent"]]],
  ] as const)(
    "asked to go for %s, which of the engine's tasks it is told to stop",
    async (_for, asked, which, named) => {
      const told: string[] = [];
      const { captures, gateway, host } = harness(backgroundTurn(150), {
        ...unhurried,
        wrapRun: withTaskStop((what) => told.push(what), 1),
      });
      gateway.enqueue("have a helper look around");
      const loop = host.runLoop();
      await eventually(() => gateway.finalized.length === 1);

      gateway.askBackgroundStop(asked);
      expect((await loop).outcome).toBe("idle");

      expect(told).toEqual([...which]);
      expect(stoppedNotices(gateway).map(({ commands }) => commands)).toEqual(
        named.map((names) => [...names]),
      );
      expect(captures.at(-1)).toEqual({
        status: "ready",
        kind: "before_idle_exit",
      });
    },
  );

  test("a worker asked to go for a new one stays when its capture fails, runs the next input, and is no seat handover", async () => {
    const work = running();
    const { entries, gateway, host, log } = harness(twoTurns, {
      ...unhurried,
      engines: work.engines,
      failures: [REFUSED],
    });
    gateway.enqueue("start a build and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.askBackgroundStop({ stop_background_for: "worker_change" });
    await untilLogged(log, "worker.idle.stop_blocked");
    expect(gateway.releases).toEqual([]);
    expect(log).not.toContain("worker.handover.kept");
    expect(
      entries.filter((entry) => entry.event === "worker.change.kept"),
    ).toEqual([
      {
        event: "worker.change.kept",
        fields: {
          reason: "capture_failed",
          turn_id: "1",
          capture_refused: "publish_failed",
        },
      },
    ]);
    gateway.enqueue("go on");
    await eventually(() => gateway.finalized.length === 2);
    gateway.requestDrain();
    expect((await loop).turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
  });

  test("the answer to a task that ended just before the stop still reaches the stream and the checkpoint", async () => {
    const work = running();
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "delay", delayMs: 30 },
        {
          type: "emit",
          message: { type: "system", subtype: "task_notification" },
        },
        // The stop is asked here, with the answer still to come.
        { type: "delay", delayMs: 150 },
        {
          type: "emit",
          message: { ...resultMessage(SESSION_ID, 1), user_message_uuid: null },
        },
        { type: "await-input" },
      ],
      { ...unhurried, engines: work.engines },
    );
    gateway.enqueue("run one build and one server in the background");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    await Bun.sleep(70);

    gateway.askBackgroundStop();
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(work.signals).toEqual(["SIGTERM"]);
    expect(
      gateway.events.filter((event) => event.event === "result"),
    ).toHaveLength(2);
    expect(gateway.checkpointCommits.at(-1)?.turn_id).toBe("1");
  });

  test("a capture that fails keeps the worker on, its work already stopped, and the session's next input runs on the same attempt", async () => {
    const work = running();
    const { captures, entries, gateway, host, log } = harness(twoTurns, {
      ...unhurried,
      engines: work.engines,
      failures: [REFUSED],
    });
    gateway.enqueue("start a build and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.askBackgroundStop();
    await untilLogged(log, "worker.idle.stop_blocked");
    // The release a drain would send is what leaves the session to a
    // recovery decision: none goes out.
    await Bun.sleep(50);
    expect(log).not.toContain("worker.stopping");
    expect(gateway.releases).toEqual([]);
    expect(work.signals).toEqual(["SIGTERM"]);
    // Counted once as a handover it kept its slot through, with the reason
    // its capture was refused for.
    expect(
      entries.filter((entry) => entry.event === "worker.handover.kept"),
    ).toEqual([
      {
        event: "worker.handover.kept",
        fields: {
          reason: "capture_failed",
          turn_id: "1",
          capture_refused: "publish_failed",
          metric: "seat_handover_kept_total",
          value: 1,
        },
      },
    ]);
    gateway.enqueue("go on");
    await eventually(() => gateway.finalized.length === 2);
    gateway.requestDrain();
    const summary = await loop;

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      gateway.calls.filter((call) => call === "bootstrapClaim"),
    ).toHaveLength(1);
    expect(captures.map((capture) => capture.kind)).toEqual([
      "turn_end",
      "before_idle_exit",
      "turn_end",
    ]);
    // The second turn's own checkpoint covers both.
    expect(gateway.finalized.map((call) => call.checkpoint?.revision)).toEqual([
      undefined,
      0,
    ]);
  });

  test("two stop_background handovers on one attempt, both with a capture that fails, announce the stop once", async () => {
    const work = running();
    const { gateway, host, log } = harness(twoTurns, {
      ...unhurried,
      engines: work.engines,
      failures: [REFUSED, REFUSED],
    });
    gateway.enqueue("start a build and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.askBackgroundStop();
    await untilLogged(log, "worker.idle.stop_blocked");
    await Bun.sleep(50);
    // The work comes back to life before the second ask.
    work.alive = [4244];
    gateway.askBackgroundStop();
    await eventually(() => work.signals.length === 2);
    await Bun.sleep(100);
    gateway.requestDrain();
    await loop;

    expect(work.signals).toEqual(["SIGTERM", "SIGTERM"]);
    expect(stoppedNotices(gateway)).toHaveLength(1);
  });

  test("a worker set to wait the work out stops nothing and stays", async () => {
    const work = running();
    const { entries, gateway, host, log } = harness(oneTurn, {
      engines: work.engines,
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 60_000,
        afterIdleGrace: "wait",
      },
      timeouts: { idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.askBackgroundStop();
    await untilLogged(log, "worker.idle.background_grace");
    await Bun.sleep(50);
    expect(work.signals).toEqual([]);
    expect(stoppedNotices(gateway)).toEqual([]);
    expect(log).not.toContain("worker.stopping");
    expect(gateway.releases).toEqual([]);
    // Counted once as a handover it kept its slot through, unstopped.
    expect(
      entries.filter((entry) => entry.event === "worker.handover.kept"),
    ).toEqual([
      {
        event: "worker.handover.kept",
        fields: {
          reason: "not_stopped",
          metric: "seat_handover_kept_total",
          value: 1,
        },
      },
    ]);

    work.alive = [];
    gateway.requestDrain();
    const summary = await loop;
    expect(summary.reason).toContain("no more input");
  });

  test("work that ended on its own meanwhile is not signalled or announced; the worker captures and goes", async () => {
    const work = running();
    const { gateway, host, log } = harness(oneTurn, {
      ...unhurried,
      engines: work.engines,
    });
    gateway.enqueue("run the tests in the background");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    work.alive = [];

    gateway.askBackgroundStop();
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(summary.reason).toContain("waiting turn");
    expect(work.signals).toEqual([]);
    expect(stoppedNotices(gateway)).toEqual([]);
    expect(log).not.toContain("worker.idle.background_stopped");
    expect(log).not.toContain("worker.handover.kept");
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
  });

  test("an answer that hands a turn runs it and stops nothing, whatever else it carries", async () => {
    const work = running();
    const { gateway, host, log } = harness(twoTurns, {
      ...unhurried,
      engines: work.engines,
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    // Both in one tick: the poll that wakes hands the turn with the ask.
    gateway.askBackgroundStop();
    gateway.enqueue("now say hi");
    await eventually(() => gateway.finalized.length === 2);

    expect(work.signals).toEqual([]);
    expect(stoppedNotices(gateway)).toEqual([]);
    expect(log).not.toContain("worker.idle.background_stopped");
    gateway.requestDrain();
    const summary = await loop;
    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
  });

  test("an answer with no stop_background leaves an idle worker's work running, as before", async () => {
    const work = running();
    const { gateway, host } = harness(oneTurn, {
      ...unhurried,
      engines: work.engines,
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    await eventually(
      () => gateway.calls.filter((call) => call === "nextInput").length >= 5,
    );

    expect(work.signals).toEqual([]);
    expect(stoppedNotices(gateway)).toEqual([]);
    expect(gateway.releases).toEqual([]);
    work.alive = [];
    gateway.requestDrain();
    await loop;
  });

  test("a SIGTERM that comes while stop_background is stopping the work hands on to the signal's drain, which stops what is left, announces it once and tries the capture once", async () => {
    const signals: string[] = [];
    let alive = [4243];
    // SIGTERM is ignored; only SIGKILL ends it.
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["node"],
      signal: (_pids, signal) => {
        signals.push(signal);
        if (signal === "SIGKILL") alive = [];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { captures, entries, gateway, host } = harness(oneTurn, {
      engines,
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 60_000,
        stopSignalWaitMs: 300,
      },
      timeouts: { drainTimeoutMs: 5_000, idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.askBackgroundStop();
    await eventually(() => signals.length === 1);

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(signals[0]).toBe("SIGTERM");
    expect(signals).toContain("SIGKILL");
    // The signal's drain announces what it stopped, so the one notice does
    // not name the handover the stop began for.
    expect(stoppedNotices(gateway)).toEqual([
      {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["node"],
      },
    ]);
    expect(entries).toContainEqual({
      event: "worker.drain.capture_owed",
      fields: { turn_id: "1", processes: 1, asked_by: "signal" },
    });
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      "drain",
    ]);
  });

  test("a SIGTERM during stop_background's stop, then the scheduler's drain during the signal's, still stops, announces and captures once, and goes once", async () => {
    const signals: string[] = [];
    let alive = [4243];
    // SIGTERM is ignored; only SIGKILL ends it.
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async () => ["node"],
      signal: (_pids, signal) => {
        signals.push(signal);
        if (signal === "SIGKILL") alive = [];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { captures, entries, gateway, host, log } = harness(oneTurn, {
      engines,
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 60_000,
        stopSignalWaitMs: 300,
      },
      timeouts: { drainTimeoutMs: 5_000, idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.askBackgroundStop();
    await eventually(() => signals.length === 1);
    host.drain("received SIGTERM");
    await eventually(() =>
      entries.some((entry) => entry.event === "worker.drain.capture_owed"),
    );

    gateway.requestDrain();
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(log.filter((event) => event === "worker.stopping")).toHaveLength(1);
    expect(signals.filter((signal) => signal === "SIGKILL")).toHaveLength(1);
    expect(stoppedNotices(gateway)).toEqual([
      {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["node"],
      },
    ]);
    // The scheduler's drain is not taken up: the signal's already owns the
    // debt, so no second capture is asked for on the gateway's behalf.
    expect(
      entries.filter((entry) => entry.event === "worker.drain.capture_owed"),
    ).toEqual([
      {
        event: "worker.drain.capture_owed",
        fields: { turn_id: "1", processes: 1, asked_by: "signal" },
      },
    ]);
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      "drain",
    ]);
  });

  test("a drain that finishes what stop_background left running announces once, naming the commands the handover stopped first too", async () => {
    const names: Record<number, string> = {
      4241: "node",
      4242: "npm",
      4243: "sleep",
    };
    const signals: string[] = [];
    let alive = [4241, 4242, 4243];
    // The handover's SIGTERM ends one process; the other two ignore SIGTERM
    // and only SIGKILL ends them.
    const engines: EngineExitWatch = {
      descendants: async () => alive,
      commands: async (pids) => pids.map((pid) => names[pid] ?? "?"),
      signal: (_pids, signal) => {
        signals.push(signal);
        if (signal === "SIGKILL") alive = [];
        else if (signals.length === 1) alive = [4242, 4243];
      },
      exited: async () => true,
      running: [],
      kill() {},
    };
    const { entries, gateway, host } = harness(oneTurn, {
      engines,
      outsideTurnCheckpoint: {
        idleBackgroundGraceMs: 60_000,
        stopSignalWaitMs: 300,
      },
      timeouts: { drainTimeoutMs: 5_000, idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);
    gateway.askBackgroundStop();
    await eventually(() => signals.length === 1);
    host.drain("received SIGTERM");
    await eventually(() =>
      entries.some((entry) => entry.event === "worker.drain.capture_owed"),
    );

    gateway.requestDrain();
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(stoppedNotices(gateway)).toEqual([
      {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["node", "npm", "sleep"],
      },
    ]);
  });

  test("a stop_background on the very poll the idle timeout and the background grace both run out on stops the work, announces it and captures once", async () => {
    const work = running();
    const { captures, gateway, host, log } = harness(oneTurn, {
      engines: work.engines,
      outsideTurnCheckpoint: { idleBackgroundGraceMs: 0 },
      timeouts: { idleTimeoutMs: 0 },
    });
    // The first poll after the turn, on which both are already due, is the
    // one that carries the ask.
    const poll = gateway.nextInput.bind(gateway);
    let polls = 0;
    gateway.nextInput = async (request) => {
      polls += 1;
      if (polls === 2) gateway.askBackgroundStop();
      return poll(request);
    };
    gateway.enqueue("start a dev server and leave it");

    const summary = await host.runLoop();

    expect(polls).toBe(2);
    expect(summary.outcome).toBe("idle");
    expect(summary.reason).toContain("waiting turn");
    expect(work.signals).toEqual(["SIGTERM"]);
    expect(
      log.filter((event) => event === "worker.idle.background_stopped"),
    ).toHaveLength(1);
    expect(stoppedNotices(gateway)).toEqual([
      {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["npm"],
        reason: "seat_handover",
      },
    ]);
    expect(captures).toEqual([
      { status: "rejected", kind: "turn_end" },
      { status: "ready", kind: "before_idle_exit" },
    ]);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
    expect(gateway.releases).toHaveLength(1);
  });

  test("a turn sent while the capture after stop_background runs stays queued: the worker finishes the capture and goes, and the next worker takes the turn", async () => {
    const work = running();
    const { captures, gateway, host } = harness(oneTurn, {
      ...unhurried,
      engines: work.engines,
      captureMs: 200,
    });
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    await eventually(() => gateway.finalized.length === 1);

    gateway.askBackgroundStop();
    await eventually(() => captures.length === 2);
    const waiting = gateway.enqueue("are you still there?");
    expect(gateway.checkpointCommits).toEqual([]);
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(summary.reason).toContain("waiting turn");
    expect(summary.turns.map((turn) => turn.turnId)).toEqual(["1"]);
    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.checkpointCommits.map((commit) => commit.turn_id)).toEqual([
      "1",
    ]);
    expect(gateway.calls.lastIndexOf("commitCheckpoint")).toBeLessThan(
      gateway.calls.indexOf("release"),
    );

    gateway.nextAttempt();
    const next = harness(oneTurn, { gateway });
    const nextLoop = next.host.runLoop();
    await untilLogged(next.log, "worker.turn.started");
    expect(next.entries).toContainEqual({
      event: "worker.turn.started",
      fields: { input_id: "msg-2", turn_id: waiting },
    });
    next.host.drain("test over");
    await nextLoop;
  });
});

describe("WorkerHost holding a publish one stage of which fails", () => {
  test("an upload the store fails is retried in the lease on the backoff, and the next input stays queued until it lands", async () => {
    const objects = createMemoryCheckpointObjectStore();
    // The turn's own upload and the first retry's.
    objects.failWrites(2);
    let staged: ReturnType<typeof stagedPort> | undefined;
    const { gateway, host } = harness(twoTurns, {
      outsideTurnCheckpoint: { retryBackoffMs: [40, 80] },
      port: (gateway) => {
        staged = stagedPort(gateway, objects);
        return staged.port;
      },
    });
    gateway.enqueue("first");
    gateway.enqueue("second, queued while the checkpoint is owed");

    const summary = await host.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    const captured = staged?.captures ?? [];
    expect(captured.slice(0, 4).map(({ at: _at, ...rest }) => rest)).toEqual([
      { status: "ready", kind: "turn_end" },
      { status: "ready", kind: "between_turns" },
      { status: "ready", kind: "between_turns" },
      { status: "ready", kind: "turn_end" },
    ]);
    // On the backoff, not at once: 40 ms, then 80.
    const [end, first, second] = captured.map((capture) => capture.at);
    expect((first ?? 0) - (end ?? 0)).toBeGreaterThanOrEqual(35);
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(75);
    // Every retry in the lease the turn ran under, and no input asked for.
    const held = heldStretch(gateway);
    expect(held).not.toContain("nextInput");
    expect(held).not.toContain("release");
    // The two retries; the turn's own request went out before its finalize.
    expect(held.filter((call) => call === "requestCheckpoint")).toHaveLength(2);
    const epoch = gateway.finalized[0]?.lease_epoch;
    expect(
      gateway.checkpointCommits.map((commit) => [
        commit.turn_id,
        commit.lease_epoch === epoch,
        commit.checkpoint.revision,
      ]),
    ).toEqual([["1", true, 0]]);
    expect(gateway.finalized[1]?.checkpoint?.revision).toBe(1);
  });

  test("a commit the gateway fails is retried in the lease on the backoff, and the next input stays queued until it lands", async () => {
    const work = oneProcess();
    const failure = new WorkerGatewayRequestError(
      503,
      "BACKEND_UNAVAILABLE",
      "the database is not answering",
      true,
    );
    // The commit fails from its first send until 400 ms later: past one
    // commit's own retries (commitRetryMs), so the publish counts as failed.
    let firstCommitAt: number | undefined;
    class FailingCommits extends FakeWorkerGateway {
      override async commitCheckpoint(
        request: Parameters<FakeWorkerGateway["commitCheckpoint"]>[0],
      ) {
        firstCommitAt ??= performance.now();
        this.checkpointCommitFailure =
          performance.now() - firstCommitAt < 400 ? failure : undefined;
        return super.commitCheckpoint(request);
      }
    }
    const gateway = new FailingCommits();
    const { captures, host, log } = harness(twoTurns, {
      engines: work.engines,
      gateway,
      outsideTurnCheckpoint: { retryBackoffMs: [40] },
      timeouts: { idleTimeoutMs: 60_000 },
    });
    gateway.enqueue("start a build in the background");
    const loop = host.runLoop();
    // The turn ends with the build running; it ends, and the capture taken
    // then uploads every time while its commit fails.
    await eventually(() => gateway.finalized.length === 1);
    work.end();
    await eventually(() => gateway.checkpointCommits.length > 0);
    gateway.enqueue("second, queued while the checkpoint is owed");
    await eventually(() => gateway.finalized.length === 2);
    host.drain("test over");
    const summary = await loop;

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(log).toContain("worker.checkpoint.failed");
    const between = captures.filter(
      (capture) => capture.kind === "between_turns",
    );
    expect(between.length).toBeGreaterThanOrEqual(2);
    expect(between.every((capture) => capture.status === "ready")).toBe(true);
    // From the first commit sent to the one that landed: no input asked for.
    const calls = gateway.calls;
    const held = calls.slice(
      calls.indexOf("commitCheckpoint"),
      calls.lastIndexOf("commitCheckpoint"),
    );
    expect(held.filter((call) => call === "commitCheckpoint").length).toBe(
      gateway.checkpointCommits.length - 1,
    );
    expect(held).not.toContain("nextInput");
    expect(held).not.toContain("release");
    const landed = gateway.checkpointCommits.at(-1);
    expect([landed?.turn_id, landed?.lease_epoch]).toEqual([
      "1",
      gateway.finalized[0]?.lease_epoch,
    ]);
    expect(gateway.checkpointRevision).toBe(1);
    expect(gateway.finalized[1]?.checkpoint?.revision).toBe(1);
  });
});

describe("WorkerHost idle exit with the default background grace", () => {
  const GRACE_MS = OUTSIDE_TURN_CHECKPOINT.idleBackgroundGraceMs;
  // Minutes of idleness without waiting them out: the loop reads its idle
  // time from performance.now().
  let skewMs = 0;
  let clock: { mockRestore(): void };

  beforeEach(() => {
    skewMs = 0;
    const real = performance.now.bind(performance);
    clock = spyOn(performance, "now").mockImplementation(() => real() + skewMs);
  });

  afterEach(() => {
    clock.mockRestore();
  });

  function hostOnDefaults(engines: EngineExitWatch) {
    return harness(oneTurn, {
      engines,
      // A lease that outlasts the skewed clock.
      gateway: new FakeWorkerGateway({ leaseTtlMs: 4 * 60 * 60_000 }),
      outsideTurnCheckpoint: { idleBackgroundGraceMs: GRACE_MS },
    });
  }

  test("work left running is not stopped for thirty minutes past the idle timeout, then it is", async () => {
    const work = oneProcess();
    const { gateway, host, log } = hostOnDefaults(work.engines);
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    let settled = false;
    void loop.then(() => {
      settled = true;
    });
    await eventually(() => log.includes("worker.idle.background_grace"));

    skewMs = 29 * 60_000;
    await Bun.sleep(150);
    expect(work.signals).toEqual([]);
    expect(settled).toBe(false);

    skewMs = 31 * 60_000;
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(work.signals).toEqual([["SIGTERM", [4243]]]);
    expect(log).toContain("worker.idle.background_stopped");
  });

  test("work that ends by itself during the grace lets the worker go at once, nothing stopped", async () => {
    const work = oneProcess();
    const { gateway, host, log } = hostOnDefaults(work.engines);
    gateway.enqueue("start a dev server and leave it");
    const loop = host.runLoop();
    let settled = false;
    void loop.then(() => {
      settled = true;
    });
    await eventually(() => log.includes("worker.idle.background_grace"));
    expect(settled).toBe(false);

    work.end();
    await eventually(() => settled);

    expect((await loop).outcome).toBe("idle");
    expect(work.signals).toEqual([]);
    expect(log).not.toContain("worker.idle.background_stopped");
  });

  test("with nothing running the worker goes at the idle timeout, with no grace", async () => {
    const work = oneProcess();
    work.end();
    const { gateway, host, log } = hostOnDefaults(work.engines);
    gateway.enqueue("say hi");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(log).not.toContain("worker.idle.background_grace");
    expect(work.signals).toEqual([]);
  });

  test("the default grace is thirty minutes", () => {
    expect(GRACE_MS).toBe(30 * 60_000);
  });
});

// Reading an untracked file needs procfs, which macOS lacks.
describe.skipIf(!existsSync("/proc/self/fd"))(
  "an untracked file over what a capture carries",
  () => {
    const LIMIT = 1024;
    let scratch: string;
    let root: string;
    const git = isolatedGit(() => scratch);

    beforeEach(async () => {
      scratch = await mkdtemp(join(tmpdir(), "idle-uncovered-"));
      root = join(scratch, "workspace");
      await mkdir(join(root, "data"), { recursive: true });
      await git(root, "init", "--quiet", "--initial-branch=main");
      await writeFile(join(root, "README.md"), "hello\n");
      await git(root, "add", "--all");
      await git(root, "commit", "--quiet", "-m", "first");
    });

    afterEach(async () => {
      await rm(scratch, { force: true, recursive: true });
    });

    /** Captures the real workspace, refusing as SessionCheckpoints does. */
    function capturingPort(gateway: FakeWorkerGateway) {
      const refusals: string[] = [];
      let bundles = 0;
      const port: WorkerCheckpointPort = {
        restorePlan: async () => ({ mode: "new" }),
        capture: async (preparation, context) => {
          if (preparation.status !== "ready") {
            context.refused?.({
              reason: preparation.reason,
              infrastructure: false,
            });
            return null;
          }
          const result = await captureWorkspace({
            root,
            bundlePath: join(scratch, `bundle-${bundles++}`),
            signal: new AbortController().signal,
            limits: {
              ...DEFAULT_WORKSPACE_CAPTURE_LIMITS,
              maxUntrackedBytes: LIMIT,
            },
            keepBranches: true,
          });
          if (result.status === "refused") {
            refusals.push(result.reason);
            context.refused?.({
              reason:
                result.overLimit === true
                  ? "workspace_too_large"
                  : "publish_failed",
              infrastructure: false,
            });
            return null;
          }
          const revision = (gateway.checkpointRevision ?? -1) + 1;
          return {
            revision,
            manifest_ref: `checkpoints/${revision}.json`,
            manifest_sha256: "a".repeat(64),
          };
        },
      };
      return { port, refusals };
    }

    test("keeps the worker past the idle timeout, takes the next input on it, and saves once more when told to go", async () => {
      await writeFile(
        join(root, "data", "blob.bin"),
        new Uint8Array(4 * LIMIT),
      );
      const gateway = new FakeWorkerGateway();
      let refusals: string[] = [];
      const { host, log } = harness(twoTurns, {
        gateway,
        port: (fake) => {
          const capturing = capturingPort(fake);
          refusals = capturing.refusals;
          return capturing.port;
        },
      });
      gateway.enqueue("write a file over the limit");

      const loop = host.runLoop();
      await untilLogged(log, "worker.idle.stop_blocked");
      gateway.enqueue("carry on with it there");
      await untilLogged(log, "worker.idle.stop_blocked", 2);
      await rm(join(root, "data", "blob.bin"));
      gateway.askLeaveUnsaved();
      const summary = await loop;

      expect(summary.outcome).toBe("idle");
      expect(summary.turns.map((turn) => turn.status)).toEqual([
        "completed",
        "completed",
      ]);
      expect(
        gateway.calls.filter((call) => call === "bootstrapClaim"),
      ).toHaveLength(1);
      expect(refusals).toContain(
        `the untracked files are over the ${LIMIT} bytes this checkpoint has left`,
      );
      expect(gateway.finalized.map((call) => call.checkpoint)).toEqual([
        null,
        null,
      ]);
      expect(
        gateway.checkpointCommits.map((call) => [
          call.turn_id,
          call.checkpoint.revision,
        ]),
      ).toEqual([["2", 0]]);
    });
  },
);
