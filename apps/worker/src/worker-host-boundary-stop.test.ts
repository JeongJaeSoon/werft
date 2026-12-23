import { describe, expect, test } from "bun:test";
import type { ControlIntent } from "@werft-ai/contracts";
import {
  type AgentInput,
  approvalInputHash,
  type RuntimeEvent,
} from "@werft-ai/runtime-core";

import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { waitFor } from "./testing/wait-for.ts";
import { WorkerHost, type WorkerHostOptions } from "./worker-host.ts";
import type { Stop } from "./worker-host-types.ts";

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

function stopOf(turnId: string): ControlIntent {
  return {
    control_id: `boundary_stop:${turnId}`,
    kind: "boundary_stop",
    target_turn_id: turnId,
    issued_at: new Date().toISOString(),
    reason: "yield",
  };
}

function ended(input: AgentInput, abortedByStop: boolean): RuntimeEvent {
  return {
    type: "turn.ended",
    turn: {
      isError: false,
      abortedByStop,
      budgetExceeded: false,
      engineResult: { outcome: "done" },
      cost: { countRestarted: false, unknown: true },
      inputs: [input.uuid],
    },
  };
}

/**
 * A run that could stop where it stands: nothing running, a transcript a
 * checkpoint holds, and an interrupt that ends the turn as the engine's does.
 */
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

function host(
  run: ScriptedRun,
  checkpoints: Partial<WorkerCheckpointPort> = {},
  memory?: WorkerHostOptions["memory"],
  times: Partial<WorkerTimeouts> = {},
) {
  const gateway = new FakeWorkerGateway(
    memory === undefined ? {} : { agentMemory: true },
  );
  const log: string[] = [];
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
    timeouts: { ...timeouts, ...times },
    workspace: noWorkspace,
    ...(memory === undefined ? {} : { memory }),
  });
  return { gateway, log, worker };
}

/** Starts turn 1 and returns once its ask reached the worker's gate. */
async function asked(
  run: ScriptedRun,
  gateway: FakeWorkerGateway,
  worker: WorkerHost,
  input: Parameters<FakeWorkerGateway["enqueue"]>[1] = {},
) {
  gateway.enqueue("go", input);
  const loop = worker.runLoop();
  await waitFor(() => run.inputs.length === 1, "the input");
  gateway.control = stopOf("1");
  await waitFor(() => run.admissionGuard !== undefined, "the gate");
  // Wrapped: an async function that returned the loop would wait for it.
  return { loop };
}

const declines = (gateway: FakeWorkerGateway) =>
  gateway.pollRequests.flatMap((poll) =>
    poll.boundary_stop_declined === undefined
      ? []
      : [poll.boundary_stop_declined],
  );

describe("WorkerHost boundary stop", () => {
  test("stops the asked turn before its next tool: the call is refused, and the turn ends interrupted as slot_yielded with its checkpoint", async () => {
    const { run, state } = stoppableRun();
    const { gateway, log, worker } = host(run);
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(false);
    gateway.control = null;
    const summary = await loop;

    expect(state.interrupts).toBe(1);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "slot_yielded" },
    ]);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    expect(declines(gateway)).toEqual([]);
    expect(log).toContain("worker.turn.stopping_at_boundary");
    // The turn is over: the gate holds no later turn's tools.
    expect(run.admissionGuard).toBeUndefined();
  });

  test("a turn stopped to give its slot up hands what it wrote to memory in after its finalize, and the folder is not put back over it", async () => {
    const { run } = stoppableRun();
    const seen: string[] = [];
    const { gateway, worker } = host(
      run,
      {},
      {
        mount: async () => "/home/agent/.memory",
        earlierDropped: () => undefined,
        turnStarts: () => {},
        harvest: async (scope) => {
          const finalized = gateway.finalized.find(
            (taken) => taken.turn_id === scope.turn_id,
          );
          seen.push(`harvest ${scope.turn_id} ${finalized?.terminal.reason}`);
          return { changed: 1, taken: 1, unread: 0 };
        },
        turnEnded: () => {
          seen.push("put back");
          return [];
        },
        folderNotice: () => undefined,
        noticeSent: () => {},
      },
    );
    const { loop } = await asked(run, gateway, worker, {
      memoryAccess: "read_write",
    });

    expect(await run.admit("c1")).toBe(false);
    gateway.control = null;
    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "slot_yielded" },
    ]);
    expect(seen).toEqual(["harvest 1 slot_yielded"]);
  });

  test("a capture that fails after the cut still ends the turn interrupted as slot_yielded, with no checkpoint, and the worker takes the next input", async () => {
    const { run, state } = stoppableRun();
    let captures = 0;
    const { gateway, worker } = host(run, {
      capture: async () => {
        captures += 1;
        return null;
      },
    });
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(false);
    gateway.control = null;
    await waitFor(() => gateway.finalized.length === 1, "the finalize");
    // Once: only a drain's cut, whose worker leaves, is taken again.
    expect(captures).toBe(1);
    gateway.enqueue("carry on");
    await waitFor(() => run.inputs.length === 2, "the next input");
    const [, next] = state.sent;
    if (next !== undefined) run.push(ended(next, false));
    const summary = await loop;

    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "interrupted",
      reason: "slot_yielded",
    });
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    // Not a turn for a recovery decision: the same worker ran the next one.
    expect(summary.outcome).toBe("idle");
    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "interrupted",
      "completed",
    ]);
  });

  test("admits a call made while another tool runs, and stops the turn at the next one", async () => {
    const { run, state } = stoppableRun();
    run.parkReadiness = { ok: false, reason: "tool_executing" };
    const { gateway, worker } = host(run);
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(true);
    expect(state.interrupts).toBe(0);

    run.parkReadiness = { ok: true, resume: "s-1" };
    expect(await run.admit("c2")).toBe(false);
    gateway.control = null;
    const summary = await loop;

    expect(summary.turns[0]?.reason).toBe("slot_yielded");
    expect(declines(gateway)).toEqual([]);
  });

  test("declines a turn that left tasks in the background: the gateway is told, and the turn runs to its own end", async () => {
    const { run, state } = stoppableRun();
    run.parkReadiness = {
      ok: false,
      reason: "tool_executing",
      background: true,
    };
    const { gateway, log, worker } = host(run);
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(true);
    await waitFor(() => declines(gateway).length > 0, "the decline");
    // The gateway repeats the ask until the decline lands; none is acted on.
    run.parkReadiness = { ok: true, resume: "s-1" };
    expect(await run.admit("c2")).toBe(true);
    gateway.control = null;
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    const summary = await loop;

    expect(declines(gateway)).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(log).toContain("worker.boundary_stop.declined");
  });

  test("declines a turn whose transcript no checkpoint would cover", async () => {
    const { run, state } = stoppableRun();
    const { gateway, worker } = host(run, {
      parkBlocked: async () => "the transcript is over its limit",
    });
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(true);
    await waitFor(() => declines(gateway).length > 0, "the decline");
    gateway.control = null;
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    await loop;

    expect(declines(gateway)).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
  });

  test("declines at once on a runtime with no gate a host can hold", async () => {
    const { run, state } = stoppableRun();
    run.holdAdmission = () => {
      throw new Error("This runtime admits tools through no gate");
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("go");
    const loop = worker.runLoop();
    await waitFor(() => run.inputs.length === 1, "the input");

    gateway.control = stopOf("1");
    await waitFor(() => declines(gateway).length > 0, "the decline");
    gateway.control = null;
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    const summary = await loop;

    expect(declines(gateway)).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
    expect(summary.turns[0]?.status).toBe("completed");
  });

  test("an ask the gateway withdrew before any tool leaves the turn alone, and the gate is given back at the next call", async () => {
    const { run, state } = stoppableRun();
    const { gateway, worker } = host(run);
    const { loop } = await asked(run, gateway, worker);

    gateway.control = null;
    const polls = gateway.pollRequests.length;
    await waitFor(
      () => gateway.pollRequests.length > polls + 1,
      "a poll without the ask",
    );
    expect(await run.admit("c1")).toBe(true);
    expect(run.admissionGuard).toBeUndefined();
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    const summary = await loop;

    expect(state.interrupts).toBe(0);
    expect(declines(gateway)).toEqual([]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a checkpoint an approval wait took while the stop was being judged is voided before the tool is admitted", async () => {
    const { run, state } = stoppableRun();
    run.capabilities = {
      ...run.capabilities,
      effective: { ...run.capabilities.effective, approvalCheckpoint: true },
    };
    run.approvalWait = run.turnEnd;
    let judging = false;
    let judged = () => {};
    const held = new Promise<void>((resolve) => {
      judged = resolve;
    });
    const { gateway, worker } = host(run, {
      parkBlocked: async () => {
        judging = true;
        await held;
        return undefined;
      },
    });
    const { loop } = await asked(run, gateway, worker);

    const admitted = run.admit("c1");
    await waitFor(() => judging, "the stop being judged");
    // A call made in parallel asks a person, and its wait takes a checkpoint.
    const input = { command: "run c2" };
    run.push(
      { type: "tool.called", toolCallId: "c2", tool: "shell" },
      {
        type: "approval.requested",
        request: {
          localId: "local-c2",
          toolCallId: "c2",
          tool: { name: "shell", input },
          inputHash: approvalInputHash("shell", input),
          askedAt: performance.now(),
          kind: "permission",
          display: input,
        },
      },
    );
    await waitFor(
      () => gateway.registrations.length === 1 && run.heldApprovalLeases === 0,
      "the checkpoint taken",
    );
    expect(gateway.invalidations).toEqual([]);
    judged();

    expect(await admitted).toBe(true);
    expect(gateway.invalidations.map((entry) => entry.manifest_ref)).toEqual([
      gateway.registrations[0]?.checkpoint?.manifest_ref ?? "none registered",
    ]);
    expect(state.interrupts).toBe(0);
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    await loop;
  });

  test("an ask for another turn than the one running is ignored", async () => {
    const { run, state } = stoppableRun();
    const { gateway, worker } = host(run);
    gateway.enqueue("go");
    const loop = worker.runLoop();
    await waitFor(() => run.inputs.length === 1, "the input");

    gateway.control = stopOf("7");
    const polls = gateway.pollRequests.length;
    await waitFor(
      () => gateway.pollRequests.length > polls + 1,
      "a poll with the ask",
    );
    expect(run.admissionGuard).toBeUndefined();
    gateway.control = null;
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    await loop;

    expect(state.interrupts).toBe(0);
    expect(declines(gateway)).toEqual([]);
  });

  test("a person's interrupt that reaches the turn first ends it as the person's stop, not as slot_yielded", async () => {
    const { run } = stoppableRun();
    const { gateway, worker } = host(run);
    const { loop } = await asked(run, gateway, worker);

    gateway.control = null;
    gateway.interrupt("1");
    const summary = await loop;

    expect(summary.turns[0]?.status).toBe("interrupted");
    expect(summary.turns[0]?.reason).not.toBe("slot_yielded");
  });
});

/** Starts turn 1 with `maxTurnMs` and returns once its time came. */
async function ranLong(
  run: ScriptedRun,
  checkpoints: Partial<WorkerCheckpointPort> = {},
) {
  const made = host(run, checkpoints, undefined, { maxTurnMs: 30 });
  made.gateway.enqueue("go");
  const loop = made.worker.runLoop();
  await waitFor(() => run.inputs.length === 1, "the input");
  await waitFor(() => run.admissionGuard !== undefined, "the gate");
  // The ask is the worker's own: polls that hand none out leave it standing.
  const polls = made.gateway.pollRequests.length;
  await waitFor(
    () => made.gateway.pollRequests.length > polls + 1,
    "polls after the time came",
  );
  return { ...made, loop };
}

describe("WorkerHost turn that ran long", () => {
  test("a turn past its time stops before its next tool and goes on in a new turn of the same worker: interrupted as ran_long with its checkpoint, nothing failed", async () => {
    const { run, state } = stoppableRun();
    const { gateway, log, loop } = await ranLong(run);

    // The time alone cut nothing: the turn stops where a tool is asked for.
    expect(state.interrupts).toBe(0);
    expect(await run.admit("c1")).toBe(false);
    await waitFor(() => gateway.finalized.length === 1, "the finalize");
    gateway.enqueue("carry on");
    await waitFor(() => run.inputs.length === 2, "the turn that carries on");
    const [, next] = state.sent;
    if (next !== undefined) run.push(ended(next, false));
    const summary = await loop;

    expect(state.interrupts).toBe(1);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "ran_long" },
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "interrupted",
      reason: "ran_long",
    });
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    // The worker neither wound down nor left the session to recovery.
    expect(summary.outcome).toBe("idle");
    expect(log).not.toContain("worker.turn.timeout");
    expect(declines(gateway)).toEqual([]);
  });

  test("a tool call running when the time comes is not cut: a call made beside it is admitted, and the turn stops at the next one", async () => {
    const { run, state } = stoppableRun();
    run.parkReadiness = { ok: false, reason: "tool_executing" };
    const { gateway, loop } = await ranLong(run);

    expect(state.interrupts).toBe(0);
    expect(await run.admit("c1")).toBe(true);
    expect(state.interrupts).toBe(0);

    run.parkReadiness = { ok: true, resume: "s-1" };
    expect(await run.admit("c2")).toBe(false);
    expect(state.interrupts).toBe(1);
    await waitFor(() => gateway.finalized.length === 1, "the finalize");
    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "ran_long" },
    ]);
  });

  test("a turn past its time that reaches its own end is completed, not failed", async () => {
    const { run, state } = stoppableRun();
    const { loop } = await ranLong(run);

    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    const summary = await loop;

    expect(state.interrupts).toBe(0);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(summary.outcome).toBe("idle");
  });

  test("a turn with tasks in the background runs on past its time, no gateway is told, and it stops once they are gone", async () => {
    const { run, state } = stoppableRun();
    run.parkReadiness = {
      ok: false,
      reason: "tool_executing",
      background: true,
    };
    const { gateway, log, loop } = await ranLong(run);

    expect(await run.admit("c1")).toBe(true);
    expect(await run.admit("c2")).toBe(true);
    expect(state.interrupts).toBe(0);
    expect(log).toContain("worker.turn.long_run_waits");

    run.parkReadiness = { ok: true, resume: "s-1" };
    expect(await run.admit("c3")).toBe(false);
    await waitFor(() => gateway.finalized.length === 1, "the finalize");
    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "ran_long" },
    ]);
    expect(declines(gateway)).toEqual([]);
  });

  test("a capture that fails after the cut still ends the turn interrupted as ran_long, with no checkpoint, and the worker carries it on", async () => {
    const { run, state } = stoppableRun();
    const { gateway, loop } = await ranLong(run, { capture: async () => null });

    expect(await run.admit("c1")).toBe(false);
    await waitFor(() => gateway.finalized.length === 1, "the finalize");
    gateway.enqueue("carry on");
    await waitFor(() => run.inputs.length === 2, "the turn that carries on");
    const [, next] = state.sent;
    if (next !== undefined) run.push(ended(next, false));
    const summary = await loop;

    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "interrupted",
      reason: "ran_long",
    });
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    expect(summary.outcome).toBe("idle");
    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "interrupted",
      "completed",
    ]);
  });

  test("an ask of the platform's that comes after the time gives the slot up: the turn ends as slot_yielded", async () => {
    const { run } = stoppableRun();
    run.parkReadiness = { ok: false, reason: "tool_executing" };
    const { gateway, log, loop } = await ranLong(run);

    gateway.control = stopOf("1");
    await waitFor(
      () =>
        log.filter((event) => event === "worker.boundary_stop.asked").length ===
        2,
      "the platform's ask",
    );
    run.parkReadiness = { ok: true, resume: "s-1" };
    expect(await run.admit("c1")).toBe(false);
    gateway.control = null;
    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "slot_yielded" },
    ]);
  });

  test("a person's interrupt of a turn past its time ends it as the person's stop, not as ran_long", async () => {
    const { run } = stoppableRun();
    const { gateway, loop } = await ranLong(run);

    gateway.interrupt("1");
    const summary = await loop;

    expect(summary.turns[0]?.status).toBe("interrupted");
    expect(summary.turns[0]?.reason).not.toBe("ran_long");
  });
});

/** Starts turn 1, signals the worker to stop, and returns once the gate holds. */
async function signalled(
  run: ScriptedRun,
  checkpoints: Partial<WorkerCheckpointPort> = {},
  times: Partial<WorkerTimeouts> = {},
) {
  const made = host(run, checkpoints, undefined, times);
  made.gateway.enqueue("go");
  const loop = made.worker.runLoop();
  await waitFor(() => run.inputs.length === 1, "the input");
  made.worker.drain("received SIGTERM");
  await waitFor(() => run.admissionGuard !== undefined, "the gate");
  return { ...made, loop };
}

describe("WorkerHost told to stop while a turn runs", () => {
  test("the turn stops before its next tool and ends interrupted as worker_drained with its checkpoint, and the worker goes", async () => {
    const { run, state } = stoppableRun();
    const { gateway, log, loop } = await signalled(run);

    expect(await run.admit("c1")).toBe(false);
    const summary = await loop;

    expect(state.interrupts).toBe(1);
    expect(summary.outcome).toBe("drained");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "worker_drained" },
    ]);
    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    expect(gateway.releases).toHaveLength(1);
    // The worker's own ask: no gateway handed it out, none is told of it.
    expect(declines(gateway)).toEqual([]);
    expect(log).toContain("worker.turn.stopping_at_boundary");
  });

  test("a capture that fails once after the cut is taken again before the finalize, which carries it", async () => {
    const { run } = stoppableRun();
    let captures = 0;
    const { gateway, loop } = await signalled(run, {
      capture: async () => {
        captures += 1;
        if (captures === 1) throw new Error("The object store did not answer");
        return {
          revision: 0,
          manifest_ref: "checkpoints/next.json",
          manifest_sha256: "a".repeat(64),
        };
      },
    });

    expect(await run.admit("c1")).toBe(false);
    await loop;

    expect(captures).toBe(2);
    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.finalized[0]?.terminal.reason).toBe("worker_drained");
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
  });

  test("captures that both fail after the cut finalize nothing: the refused end fails the worker, and the turn is left to the lost-worker path", async () => {
    const { run } = stoppableRun();
    let captures = 0;
    const { gateway, loop } = await signalled(run, {
      capture: async () => {
        captures += 1;
        throw new Error("The object store did not answer");
      },
    });

    expect(await run.admit("c1")).toBe(false);
    const summary = await loop;

    expect(captures).toBe(2);
    expect(gateway.finalized).toEqual([]);
    expect(summary.outcome).toBe("failed");
  });

  // The gateway refuses that end and tells a muted thread the work was not
  // saved, which it can only do if the end reaches it.
  test("a capture that never answers gives way while the drain still has time to report the end", async () => {
    const { run } = stoppableRun();
    const { gateway, loop } = await signalled(
      run,
      { capture: () => new Promise(() => {}) },
      { drainTimeoutMs: 400 },
    );

    expect(await run.admit("c1")).toBe(false);
    const summary = await loop;

    expect(gateway.calls).toContain("finalize");
    expect(summary.outcome).toBe("failed");
  });

  // Never, or only after the grace: a store too slow for the engine's own
  // writes looks the same to the worker.
  test.each([undefined, 60])(
    "a cut whose engine gives no end in time (ends after %p ms) is refused as an unsaved one, with the engine closed and nothing captured",
    async (endsAfterMs) => {
      const { run, state } = stoppableRun();
      run.interrupt = async () => {
        const last = state.sent.at(-1);
        if (endsAfterMs !== undefined && last !== undefined) {
          setTimeout(() => run.push(ended(last, true)), endsAfterMs);
        }
        return { stillQueued: [] };
      };
      let captures = 0;
      let callsAtClose: number | undefined;
      const { gateway, worker } = host(
        run,
        {
          capture: async () => {
            captures += 1;
            return null;
          },
        },
        undefined,
        { interruptGraceMs: 20 },
      );
      run.closing = async () => {
        callsAtClose ??= gateway.calls.length;
      };
      gateway.enqueue("go");
      const loop = worker.runLoop();
      await waitFor(() => run.inputs.length === 1, "the input");
      worker.drain("received SIGTERM");
      await waitFor(() => run.admissionGuard !== undefined, "the gate");

      expect(await run.admit("c1")).toBe(false);
      const summary = await loop;

      expect(gateway.calls).toContain("finalize");
      expect(gateway.finalized).toEqual([]);
      expect(captures).toBe(0);
      // The engine is gone before the worker gives the session up.
      expect(callsAtClose).toBeLessThanOrEqual(
        gateway.calls.indexOf("release"),
      );
      expect(summary.outcome).toBe("failed");
    },
  );

  test("a yield's cut whose engine gives no end is still finalized as unknown", async () => {
    const { run } = stoppableRun();
    run.interrupt = async () => ({ stillQueued: [] });
    const { gateway, worker } = host(run, {}, undefined, {
      interruptGraceMs: 20,
    });
    const { loop } = await asked(run, gateway, worker);

    expect(await run.admit("c1")).toBe(false);
    await loop;

    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "outcome_unknown",
      reason: "interrupt_unanswered",
    });
  });

  test("a second signal and a call made beside the one that stopped the turn cut it once and finalize it once", async () => {
    const { run, state } = stoppableRun();
    const { gateway, log, worker, loop } = await signalled(run);

    worker.drain("received SIGINT");
    const [first, second] = await Promise.all([
      run.admit("c1"),
      run.admit("c2"),
    ]);
    worker.drain("received SIGTERM");
    const summary = await loop;

    expect([first, second]).toEqual([false, false]);
    expect(state.interrupts).toBe(1);
    expect(gateway.finalized).toHaveLength(1);
    expect(
      log.filter((event) => event === "worker.boundary_stop.asked"),
    ).toHaveLength(1);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "worker_drained" },
    ]);
  });

  test("a turn with tasks in the background is not cut: its tools are admitted, no gateway is told, and it ends as it would have", async () => {
    const { run, state } = stoppableRun();
    run.parkReadiness = {
      ok: false,
      reason: "tool_executing",
      background: true,
    };
    const { gateway, log, loop } = await signalled(run);

    expect(await run.admit("c1")).toBe(true);
    expect(await run.admit("c2")).toBe(true);
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    const summary = await loop;

    expect(state.interrupts).toBe(0);
    expect(log).toContain("worker.turn.drain_stop_waits");
    expect(declines(gateway)).toEqual([]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(summary.outcome).toBe("drained");
  });

  test("a turn that reaches its own end with no tool after the signal is completed, not stopped", async () => {
    const { run, state } = stoppableRun();
    const { loop } = await signalled(run);

    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    const summary = await loop;

    expect(state.interrupts).toBe(0);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a platform's ask the turn had not stopped for yet gives way: the turn ends as worker_drained", async () => {
    const { run } = stoppableRun();
    run.parkReadiness = { ok: false, reason: "tool_executing" };
    const { gateway, log, worker } = host(run);
    const { loop } = await asked(run, gateway, worker);
    expect(await run.admit("c1")).toBe(true);

    worker.drain("received SIGTERM");
    run.parkReadiness = { ok: true, resume: "s-1" };
    expect(await run.admit("c2")).toBe(false);
    gateway.control = null;
    const summary = await loop;

    expect(
      log.filter((event) => event === "worker.boundary_stop.asked"),
    ).toHaveLength(2);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "worker_drained" },
    ]);
  });

  test("a platform's ask does not cut the turn of a worker draining for a reason of its own", async () => {
    const { run, state } = stoppableRun();
    const { gateway, worker } = host(run);
    const { loop } = await asked(run, gateway, worker);
    // As the loop does for a turn that needs a recovery decision.
    (worker as unknown as { stop(stop: Stop): void }).stop({
      kind: "drain",
      reason: "a drain of its own",
    });

    expect(await run.admit("c1")).toBe(true);
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    gateway.control = null;
    await loop;

    expect(state.interrupts).toBe(0);
  });

  test("a worker told to stop between turns goes as before: nothing more is cut or finalized", async () => {
    const { run, state } = stoppableRun();
    const { gateway, log, worker } = host(run, {}, undefined, {
      idleTimeoutMs: 60_000,
    });
    gateway.enqueue("go");
    const loop = worker.runLoop();
    await waitFor(() => run.inputs.length === 1, "the input");
    const [sent] = state.sent;
    if (sent !== undefined) run.push(ended(sent, false));
    await waitFor(() => gateway.finalized.length === 1, "the finalize");

    worker.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(state.interrupts).toBe(0);
    expect(gateway.finalized).toHaveLength(1);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(log).not.toContain("worker.boundary_stop.asked");
  });
});
