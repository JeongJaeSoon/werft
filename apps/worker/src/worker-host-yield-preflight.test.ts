import { describe, expect, test } from "bun:test";
import type { ControlIntent } from "@werft-ai/contracts";
import type { AgentInput, RuntimeEvent } from "@werft-ai/runtime-core";

import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { waitFor } from "./testing/wait-for.ts";
import { WorkerHost } from "./worker-host.ts";
import { INTERRUPT_CAPTURE_MS } from "./yield-preflight.ts";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 2_000,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const stopOf = (turnId: string): ControlIntent => ({
  control_id: `boundary_stop:${turnId}`,
  kind: "boundary_stop",
  target_turn_id: turnId,
  issued_at: new Date().toISOString(),
  reason: "yield",
});

const ended = (input: AgentInput, abortedByStop: boolean): RuntimeEvent => ({
  type: "turn.ended",
  turn: {
    isError: false,
    abortedByStop,
    budgetExceeded: false,
    engineResult: { outcome: "done" },
    cost: { countRestarted: false, unknown: true },
    inputs: [input.uuid],
  },
});

/** A run that could stop where it stands, as far as the run can tell. */
function stoppableRun() {
  const run = new ScriptedRun();
  run.capabilities = {
    ...run.capabilities,
    effective: { ...run.capabilities.effective, checkpoint: true },
  };
  run.parkReadiness = { ok: true, resume: "s-1" };
  run.turnEnd = {
    status: "ready",
    checkpoint: { engine: "scripted", resume: "s-1", sdkVersion: "0" },
  };
  const state = { interrupts: 0, sent: [] as AgentInput[] };
  run.onSend = (input) => {
    state.sent.push(input);
  };
  run.interrupt = async () => {
    state.interrupts += 1;
    const last = state.sent.at(-1);
    if (last !== undefined) run.push(ended(last, true));
    return { stillQueued: [] };
  };
  return { run, state };
}

/** Processes in the workspace, as the engine watch would find them. */
function workspaceProcesses(pids: number[]) {
  const found = { pids };
  const engines: EngineExitWatch = {
    descendants: async () => found.pids,
    commands: async (asked) => (asked.length > 0 ? ["vite"] : []),
    exited: async () => true,
    running: [],
    kill: () => {},
  };
  return { engines, found };
}

function host(
  run: ScriptedRun,
  checkpoints: Partial<WorkerCheckpointPort> = {},
  engines?: EngineExitWatch,
  extra: {
    times?: Partial<WorkerTimeouts>;
    now?: () => Date;
    log?: string[];
  } = {},
) {
  const gateway = new FakeWorkerGateway();
  const log = extra.log ?? [];
  const worker = new WorkerHost({
    checkpoints: {
      restorePlan: async () => ({ mode: "new" }),
      capture: async (preparation) =>
        preparation.status === "ready"
          ? {
              revision: (gateway.checkpointRevision ?? -1) + 1,
              manifest_ref: "checkpoints/next.json",
              manifest_sha256: "a".repeat(64),
            }
          : null,
      parkBlocked: async () => undefined,
      lastCaptureMs: () => 1_000,
      workspaceRefused: async () => undefined,
      ...checkpoints,
    },
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: {
      info: (event) => log.push(event),
      warn: (event) => log.push(event),
      error: (event) => log.push(event),
    },
    runtimes: { launcherFor: () => ({ start: () => run }) },
    timeouts: { ...timeouts, ...extra.times },
    workspace: noWorkspace,
    ...(engines === undefined ? {} : { engines }),
    ...(extra.now === undefined ? {} : { now: extra.now }),
  });
  return { gateway, worker };
}

/** Starts turn 1 and returns once its ask reached the worker's gate. */
async function asked(
  run: ScriptedRun,
  gateway: FakeWorkerGateway,
  worker: WorkerHost,
) {
  gateway.enqueue("go");
  const loop = worker.runLoop();
  await waitFor(() => run.inputs.length === 1, "the input");
  gateway.control = stopOf("1");
  await waitFor(() => run.admissionGuard !== undefined, "the gate");
  return { loop };
}

const declines = (gateway: FakeWorkerGateway) =>
  gateway.pollRequests.flatMap((poll) =>
    poll.boundary_stop_declined === undefined
      ? []
      : [poll.boundary_stop_declined],
  );

/**
 * Asks turn 1 to stop, expects the decline at its next tool, and lets the
 * turn run on to its own end.
 */
async function declinedThenRunOn(
  checkpoints: Partial<WorkerCheckpointPort>,
  engines?: EngineExitWatch,
  afterDecline: () => void = () => {},
) {
  const { run, state } = stoppableRun();
  const { gateway, worker } = host(run, checkpoints, engines);
  const { loop } = await asked(run, gateway, worker);

  const first = await run.admit("c1");
  await waitFor(() => declines(gateway).length > 0, "the decline");
  afterDecline();
  const second = await run.admit("c2");
  gateway.control = null;
  const [sent] = state.sent;
  if (sent !== undefined) run.push(ended(sent, false));
  const summary = await loop;
  return { first, second, gateway, state, summary };
}

describe("WorkerHost yield preflight", () => {
  test("declines when a process still runs in the workspace", async () => {
    const { engines, found } = workspaceProcesses([4242]);
    const { first, gateway, state } = await declinedThenRunOn(
      {},
      engines,
      () => {
        found.pids = [];
      },
    );

    expect(first).toBe(true);
    expect(declines(gateway)).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
  });

  test("declines when the workspace capture would be refused", async () => {
    const { first, gateway, state } = await declinedThenRunOn({
      workspaceRefused: async () =>
        "untracked vendor/lib/ is a nested repository, which a checkpoint cannot carry",
    });

    expect(first).toBe(true);
    expect(declines(gateway)).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
  });

  test("declines when the last capture took over 30 seconds", async () => {
    const { first, gateway, state } = await declinedThenRunOn({
      lastCaptureMs: () => 30_001,
    });

    expect(first).toBe(true);
    expect(declines(gateway)).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
  });

  test("a preflight that throws declines once and admits every tool left in the turn", async () => {
    const { run, state } = stoppableRun();
    const calls = { preflight: 0 };
    const { gateway, worker } = host(run, {
      workspaceRefused: async () => {
        calls.preflight += 1;
        throw Object.assign(new Error("ENOSPC: no space left on device"), {
          code: "ENOSPC",
        });
      },
    });
    const { loop } = await asked(run, gateway, worker);

    const admitted = [
      await run.admit("c1"),
      await run.admit("c2"),
      await run.admit("c3"),
    ];
    expect(admitted).toEqual([true, true, true]);
    await waitFor(() => declines(gateway).length > 0, "the decline");
    gateway.control = null;
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    const summary = await loop;

    expect(declines(gateway)).toEqual(["1"]);
    expect(calls.preflight).toBe(1);
    expect(state.interrupts).toBe(0);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a declined turn keeps its slot and runs on to its own end on the same worker", async () => {
    const { engines, found } = workspaceProcesses([4242]);
    const { second, gateway, summary } = await declinedThenRunOn(
      {},
      engines,
      () => {
        found.pids = [];
      },
    );

    expect(second).toBe(true);
    expect(summary.outcome).toBe("idle");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
  });

  test("a turn none of the checks holds stops before its next tool as before, ending slot_yielded with its checkpoint", async () => {
    const { run, state } = stoppableRun();
    const { engines } = workspaceProcesses([]);
    const { gateway, worker } = host(
      run,
      { lastCaptureMs: () => 30_000 },
      engines,
    );
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(false);
    gateway.control = null;
    const summary = await loop;

    expect(state.interrupts).toBe(1);
    expect(declines(gateway)).toEqual([]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "slot_yielded" },
    ]);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
  });

  test("a capture that throws after the stop leaves the turn owed a checkpoint, which the worker takes before it goes", async () => {
    const { run } = stoppableRun();
    const captures = { count: 0 };
    const { gateway, worker } = host(run, {
      capture: async (preparation) => {
        captures.count += 1;
        if (captures.count === 1) throw new Error("the object store is down");
        return preparation.status === "ready"
          ? {
              revision: (gateway.checkpointRevision ?? -1) + 1,
              manifest_ref: "checkpoints/next.json",
              manifest_sha256: "a".repeat(64),
            }
          : null;
      },
    });
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(false);
    gateway.control = null;
    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "slot_yielded" },
    ]);
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    expect(gateway.checkpointCommits.map((call) => call.turn_id)).toEqual([
      "1",
    ]);
  });
});

/**
 * Starts turn 1 with a short turn time on a clock the test moves, and
 * returns once the worker's own ask stands at the gate.
 */
async function ranLong(
  run: ScriptedRun,
  checkpoints: Partial<WorkerCheckpointPort>,
  engines?: EngineExitWatch,
) {
  const clock = { ms: Date.now() };
  const log: string[] = [];
  const made = host(run, checkpoints, engines, {
    times: { maxTurnMs: 30 },
    now: () => new Date(clock.ms),
    log,
  });
  made.gateway.enqueue("go");
  const loop = made.worker.runLoop();
  await waitFor(() => run.inputs.length === 1, "the input");
  await waitFor(() => run.admissionGuard !== undefined, "the gate");
  await waitFor(
    () => log.includes("worker.boundary_stop.asked"),
    "the worker's own ask",
  );
  return { ...made, clock, log, loop };
}

describe("WorkerHost yield preflight on a turn that ran long", () => {
  test("a process in the workspace holds the worker's own stop: tools are admitted, no gateway is told, the preflight is not run again for 30 seconds, and the turn stops as ran_long at the first tool after that once the process is gone", async () => {
    const { run, state } = stoppableRun();
    const { engines, found } = workspaceProcesses([4242]);
    const scans = { count: 0 };
    const descendants = engines.descendants;
    engines.descendants = async () => {
      scans.count += 1;
      return (await descendants?.()) ?? [];
    };
    const { gateway, clock, log, loop } = await ranLong(run, {}, engines);

    expect(await run.admit("c1")).toBe(true);
    expect(scans.count).toBe(1);
    expect(log).toContain("worker.turn.long_run_waits");

    found.pids = [];
    clock.ms += INTERRUPT_CAPTURE_MS - 1;
    expect(await run.admit("c2")).toBe(true);
    expect(scans.count).toBe(1);
    expect(state.interrupts).toBe(0);

    clock.ms += 1;
    expect(await run.admit("c3")).toBe(false);
    expect(scans.count).toBe(2);
    await waitFor(() => gateway.finalized.length === 1, "the finalize");
    const summary = await loop;

    expect(state.interrupts).toBe(1);
    expect(declines(gateway)).toEqual([]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "ran_long" },
    ]);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
  });

  test("a slow preflight that throws holds the worker's own stop the same way: kept for nine times as long as it took, then judged again", async () => {
    const { run, state } = stoppableRun();
    const calls = { preflight: 0, fails: true };
    let slow = () => {};
    const { gateway, clock, loop } = await ranLong(run, {
      workspaceRefused: async () => {
        calls.preflight += 1;
        slow();
        if (calls.fails) throw new Error("ENOSPC: no space left on device");
        return undefined;
      },
    });
    slow = () => {
      clock.ms += INTERRUPT_CAPTURE_MS;
    };

    expect(await run.admit("c1")).toBe(true);
    calls.fails = false;
    clock.ms += 9 * INTERRUPT_CAPTURE_MS - 1;
    expect(await run.admit("c2")).toBe(true);
    expect(calls.preflight).toBe(1);

    clock.ms += 1;
    expect(await run.admit("c3")).toBe(false);
    expect(calls.preflight).toBe(2);
    await waitFor(() => gateway.finalized.length === 1, "the finalize");
    const summary = await loop;

    expect(state.interrupts).toBe(1);
    expect(declines(gateway)).toEqual([]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "ran_long" },
    ]);
  });
});
