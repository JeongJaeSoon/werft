import { describe, expect, test } from "bun:test";
import type { ControlIntent } from "@werft-ai/contracts";
import {
  type AgentRun,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { ScriptedStep } from "@werft-ai/runtime-core/testing";

import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { scriptedRuntime, startScripted } from "./testing/scripted-engine.ts";
import { resultMessage } from "./testing/sdk-messages.ts";
import { waitFor } from "./testing/wait-for.ts";
import { WorkerHost } from "./worker-host.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const pause = (last: string): ControlIntent => ({
  control_id: `0b6f7d1e-6a55-4c1e-9d59-2f7ad3a4c0${last}`,
  kind: "pause",
  target_turn_id: null,
  issued_at: "2026-10-27T00:00:00.000Z",
});
const PAUSE = pause("ab");

const REJECTED = {
  status: "rejected",
  reason: "background_writer",
  detail: "Work runs in the background",
} as const;

/** One piece of background work, which ends only when it is stopped. */
function background(kind: "command" | "subagent") {
  const work = { alive: false, heeds: true, stops: 0 };
  const stop = () => {
    work.stops += 1;
    if (work.heeds) work.alive = false;
  };
  const shell = () => work.alive && kind === "command";
  const engines: EngineExitWatch = {
    descendants: async () => (shell() ? [4243] : []),
    commands: async (pids) => pids.map(() => "bun"),
    signal: stop,
    exited: async () => true,
    running: [],
    kill() {},
  };
  const wrapRun = (run: AgentRun): AgentRun =>
    new Proxy(run, {
      get(target, key, receiver) {
        // A shell's process is ended by signal.
        if (key === "stopShellTasks") return async () => {};
        if (key === "stopSubagents") {
          return async () => {
            if (!work.alive || kind === "command") return 0;
            stop();
            return 1;
          };
        }
        if (work.alive && key === "backgroundTasks") {
          return () => [
            { id: "task", command: kind === "command" ? "bun" : null },
          ];
        }
        if (work.alive && key === "parkable") {
          return () => ({
            ok: false,
            reason: "tool_executing",
            background: true,
          });
        }
        if (work.alive && key === "prepareCheckpoint") {
          return async () => REJECTED;
        }
        if (work.alive && key === "leaseCheckpoint") {
          return async () => ({ lease: null, preparation: REJECTED });
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return { engines, work, wrapRun };
}

/**
 * A worker whose pause is refused as the server refuses it, until the last
 * turn is saved; `failures` saves fail first.
 */
function harness(
  steps: ScriptedStep[],
  held: ReturnType<typeof background>,
  failures = 0,
) {
  const gateway = new FakeWorkerGateway();
  const order: string[] = [];
  const unsaved = new WorkerGatewayRequestError(
    409,
    "CHECKPOINT_UNAVAILABLE",
    "The pause cannot commit yet (checkpoint_unavailable); keep the lease",
    false,
  );
  gateway.pauseRefusal = unsaved;
  const saved = () => {
    gateway.pauseRefusal = undefined;
    order.push("saved");
  };
  const append = gateway.appendEvents.bind(gateway);
  const commit = gateway.commitCheckpoint.bind(gateway);
  const finalize = gateway.finalize.bind(gateway);
  Object.assign(gateway, {
    appendEvents: async (request: Parameters<typeof append>[0]) => {
      for (const { data } of request.events) {
        const { subtype } = data as { subtype?: string };
        if (subtype === "background_tasks_stopped") order.push("told");
      }
      return append(request);
    },
    commitCheckpoint: async (request: Parameters<typeof commit>[0]) => {
      const response = await commit(request);
      saved();
      return response;
    },
    finalize: async (request: Parameters<typeof finalize>[0]) => {
      const response = await finalize(request);
      if (request.checkpoint === null) gateway.pauseRefusal = unsaved;
      else saved();
      return response;
    },
  });
  let fails = failures;
  let revision = 0;
  const checkpoints: WorkerCheckpointPort = {
    restorePlan: async () => ({ mode: "new" }),
    capture: async (preparation, context) => {
      if (preparation.status !== "ready") {
        context.refused?.({
          reason: preparation.reason,
          infrastructure: false,
        });
        return null;
      }
      if (fails > 0) {
        fails -= 1;
        context.refused?.({ reason: "publish_failed", infrastructure: false });
        return null;
      }
      return {
        revision: revision++,
        manifest_ref: "checkpoints/0.json",
        manifest_sha256: "a".repeat(64),
      };
    },
  };
  const log: string[] = [];
  const record = (event: string) => {
    log.push(event);
  };
  const runtime = scriptedRuntime(steps);
  const host = new WorkerHost({
    checkpoints,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: { info: record, warn: record, error: record },
    runtimes: {
      launcherFor: () => ({
        start: (launch) => held.wrapRun(startScripted(runtime, launch)),
      }),
    },
    engines: held.engines,
    timeouts: {
      answerPollIntervalMs: 2,
      claimTimeoutMs: 200,
      drainTimeoutMs: 1_000,
      heartbeatIntervalMs: 5,
      idleTimeoutMs: 60_000,
      maxTurnMs: 60_000,
      nextInputRetryTimeoutMs: 60_000,
      nextInputWaitMs: 15,
      questionTimeoutMs: 30_000,
      requestTimeoutMs: 1_000,
      startupTimeoutMs: 60_000,
    },
    workspace: noWorkspace,
    outsideTurnCheckpoint: {
      idleBackgroundGraceMs: 60_000,
      stopSignalWaitMs: 30,
      settleWaitMs: 200,
      retryBackoffMs: [5],
      retryHoldMs: 2_000,
      commitRetryMs: 200,
      idleRetryMs: [50],
      idleRetrySpread: 0,
    },
  });
  const stops = () =>
    gateway.events
      .map(({ data }) => data as Record<string, unknown>)
      .filter(({ subtype }) => subtype === "background_tasks_stopped");
  return { gateway, host, log, order, runtime, stops };
}

const TURNS: ScriptedStep[] = [
  { type: "await-input" },
  { type: "delay", delayMs: 40 },
  { type: "emit", message: resultMessage(SESSION_ID, 1) },
  { type: "await-input" },
  { type: "delay", delayMs: 40 },
  { type: "emit", message: resultMessage(SESSION_ID, 2) },
  { type: "await-input" },
];

describe("WorkerHost paused with background work running", () => {
  test.each([
    ["command", "during"],
    ["command", "after"],
    ["subagent", "during"],
    ["subagent", "after"],
  ] as const)(
    "a %s left running is stopped by a pause asked %s the turn, said to be, and the session saved and paused",
    async (kind, when) => {
      const held = background(kind);
      const run = harness(TURNS, held);
      const { gateway, host, order, runtime, stops } = run;
      gateway.enqueue("run it in the background");
      const loop = host.runLoop();
      await waitFor(() => runtime.inputs.length === 1, "the turn");
      held.work.alive = true;
      if (when === "after") {
        await waitFor(() => gateway.finalized.length === 1, "its end");
        await Bun.sleep(30);
        expect(held.work.stops).toBe(0);
      }

      gateway.control = PAUSE;
      const { outcome, turns } = await loop;

      expect(outcome).toBe("paused");
      expect(turns.map(({ status }) => status)).toEqual(["completed"]);
      expect(held.work.stops).toBe(1);
      expect(stops()).toEqual([
        {
          type: "system",
          subtype: "background_tasks_stopped",
          commands: [kind === "command" ? "bun" : "subagent"],
          reason: "session_paused",
        },
      ]);
      // Both are in before the pause is asked to commit.
      expect([...order].sort()).toEqual(["saved", "told"]);
      expect(gateway.releases.at(-1)?.pause_control_id).toBe(PAUSE.control_id);
    },
  );

  test("work of the turn that waits for an answer is stopped, and the turn parked", async () => {
    const held = background("command");
    const { gateway, host, stops } = harness(
      [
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
      ],
      held,
    );
    gateway.enqueue("run it, then list the files");
    const loop = host.runLoop();
    await waitFor(() => gateway.questions().length === 1, "the question");
    held.work.alive = true;

    gateway.control = PAUSE;
    const { outcome, turns } = await loop;

    expect(outcome).toBe("paused");
    expect(turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "input_wait_parked" },
    ]);
    expect(stops()).toMatchObject([
      { commands: ["bun"], reason: "session_paused" },
    ]);
  });

  test("work no signal ends keeps the worker, is stopped again with each retry, and the pause commits once it is gone", async () => {
    const held = background("command");
    held.work.heeds = false;
    const { gateway, host, log, runtime, stops } = harness(TURNS, held);
    gateway.enqueue("run it in the background");
    const loop = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "the turn");
    held.work.alive = true;
    gateway.control = PAUSE;

    // SIGTERM and SIGKILL, twice over.
    await waitFor(() => held.work.stops >= 4, "the retry");
    expect(log).toContain("worker.pause.blocked");
    expect(log).not.toContain("worker.pause.committed");

    held.work.heeds = true;
    expect((await loop).outcome).toBe("paused");
    expect(stops()).toHaveLength(1);
  });

  test("a save that fails after the stop is tried again, and the pause commits once it lands", async () => {
    const held = background("command");
    const { gateway, host, log, runtime, stops } = harness(TURNS, held, 2);
    gateway.enqueue("run it in the background");
    const loop = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "the turn");
    held.work.alive = true;
    gateway.control = PAUSE;

    expect((await loop).outcome).toBe("paused");
    expect(log).toContain("worker.pause.blocked");
    expect(held.work.stops).toBe(1);
    expect(stops()).toHaveLength(1);
  });

  test("a worker that runs on after a pause was taken back says so again with the next pause", async () => {
    const held = background("command");
    const { gateway, host, log, runtime, stops } = harness(TURNS, held, 1);
    gateway.enqueue("run it in the background");
    const loop = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "the turn");
    held.work.alive = true;
    gateway.control = PAUSE;
    await waitFor(() => log.includes("worker.pause.blocked"), "the refusal");
    gateway.control = null;
    gateway.pauseRefusal = new WorkerGatewayRequestError(
      409,
      "REQUEST_STALE",
      "The pause this release answers is no longer the session's open one",
      false,
    );
    await waitFor(() => log.includes("worker.pause.withdrawn"), "the resume");

    gateway.enqueue("and again");
    await waitFor(() => runtime.inputs.length === 2, "the next turn");
    held.work.alive = true;
    gateway.control = pause("ac");

    expect((await loop).outcome).toBe("paused");
    expect(held.work.stops).toBe(2);
    expect(stops()).toMatchObject([
      { reason: "session_paused" },
      { reason: "session_paused" },
    ]);
  });
});
