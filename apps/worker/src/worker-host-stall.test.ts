import { describe, expect, test } from "bun:test";
import { type RuntimeConfig, TURN_STALLED_REASON } from "@werft-ai/contracts";
import type { AgentRun } from "@werft-ai/runtime-core";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";
import { installedRuntimes } from "@werft-ai/runtime-registry";
import type { WorkerTimeouts } from "./config.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import {
  SCRIPTED_KIND,
  scriptedRuntime,
  startScripted,
} from "./testing/scripted-engine.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { waitFor } from "./testing/wait-for.ts";
import { WORKING_CPU_TICKS } from "./turn-stall.ts";
import {
  inputUuid,
  type RuntimeRegistry,
  WorkerHost,
  type WorkerLogger,
} from "./worker-host.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const codec = installedRuntimes.find(
  (runtime) => runtime.descriptor.kind === SCRIPTED_KIND,
)?.eventCodec;

const silent: WorkerLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 5_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

function uuidForTurn(turn: number): string {
  return inputUuid(SESSION_ID, String(turn), `msg-${turn}`);
}

const session = { parent_tool_use_id: null, session_id: "fake-session" };

function assistant(text: string): EngineMessage {
  return {
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
    ...session,
  };
}

function toolUse(ids: string[]): EngineMessage {
  return {
    type: "assistant",
    message: {
      role: "assistant",
      content: ids.map((id) => ({
        type: "tool_use",
        id,
        name: "Bash",
        input: {},
      })),
    },
    ...session,
  };
}

function toolOutput(id: string): EngineMessage {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
    },
    ...session,
  };
}

/** What the engine sends about a tool that has not returned yet. */
function toolProgress(id: string, seconds: number): EngineMessage {
  return {
    type: "tool_progress",
    tool_use_id: id,
    tool_name: "Bash",
    parent_tool_use_id: null,
    elapsed_time_seconds: seconds,
    uuid: crypto.randomUUID(),
    session_id: "fake-session",
  };
}

function result(turn: number): EngineMessage {
  return {
    type: "result",
    subtype: "success",
    session_id: "fake-session",
    is_error: false,
    usage: { input_tokens: 3 },
    user_message_uuid: uuidForTurn(turn),
  };
}

/** The stall time is in seconds on the wire; these tests use a fraction of one. */
function harness(
  steps: ScriptedStep[],
  options: {
    stallAfterSec?: number;
    timeouts?: Partial<WorkerTimeouts>;
    wrap?: (run: AgentRun) => AgentRun;
    engines?: EngineExitWatch;
  } = {},
) {
  const gateway = new FakeWorkerGateway();
  gateway.stallAfterSec = options.stallAfterSec;
  const runtime = scriptedRuntime(steps);
  const launched: RuntimeConfig[] = [];
  const runtimes: RuntimeRegistry = {
    launcherFor: () => ({
      start: (launch) => {
        launched.push(launch.runtimeConfig);
        const wrap = options.wrap ?? ((run: AgentRun) => run);
        return wrap(startScripted(runtime, launch));
      },
    }),
  };
  const host = new WorkerHost({
    checkpoints: unwiredCheckpoints,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: silent,
    runtimes,
    timeouts: { ...timeouts, ...options.timeouts },
    workspace: noWorkspace,
    eventCodecFor: () => codec,
    ...(options.engines && { engines: options.engines }),
  });
  return { gateway, host, launched, runtime };
}

/** One process under the engine that has used `cpuTicks` more at each look. */
function toolProcess(cpuTicks: number): EngineExitWatch {
  let used = 0;
  return {
    descendants: async () => [7],
    usage: async () => {
      used += cpuTicks;
      return new Map([[7, { cpuTicks: used, ioBytes: 0 }]]);
    },
    exited: async () => true,
    running: [],
    kill: () => {},
  };
}

/** A run whose engine says a tool is executing. */
function executing(run: AgentRun): AgentRun {
  return Object.assign(Object.create(run) as AgentRun, {
    parkable: () => ({ ok: false, reason: "tool_executing" }) as const,
  });
}

/** A tool call that prints nothing for `quietMs`, then returns. */
function quietTool(quietMs: number): ScriptedStep[] {
  return [
    { type: "await-input" },
    { type: "emit", message: toolUse(["t1"]) },
    { type: "delay", delayMs: quietMs },
    { type: "emit", message: toolOutput("t1") },
    { type: "emit", message: result(1) },
    { type: "await-input" },
  ];
}

describe("WorkerHost stalled turn", () => {
  test("a turn with no model request and no tool output for the stall time is ended turn_stalled, and the session takes the next input", async () => {
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: assistant("looking") },
        // A model request or a tool that never answers.
        { type: "delay", delayMs: 10_000 },
        { type: "emit", message: result(1) },
        { type: "await-input" },
        { type: "emit", message: assistant("done") },
        { type: "emit", message: result(2) },
        { type: "await-input" },
      ],
      { stallAfterSec: 0.1 },
    );
    gateway.enqueue("hang");
    gateway.enqueue("go on");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "failed", reason: TURN_STALLED_REASON },
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(gateway.finalized.map((f) => f.terminal.reason)).toEqual([
      "turn_stalled",
      null,
    ]);
    expect(runtime.inputs).toHaveLength(2);
  });

  test("tool output inside the window restarts the clock", async () => {
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "delay", delayMs: 100 },
        { type: "emit", message: toolUse(["t1"]) },
        { type: "delay", delayMs: 100 },
        { type: "emit", message: toolOutput("t1") },
        { type: "delay", delayMs: 100 },
        { type: "emit", message: toolUse(["t2"]) },
        { type: "delay", delayMs: 100 },
        { type: "emit", message: toolOutput("t2") },
        { type: "delay", delayMs: 100 },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      // Well past the window in all, never past it between two events.
      { stallAfterSec: 0.3 },
    );
    gateway.enqueue("work steadily");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("tool outputs alone, with no model event between them, hold the clock off", async () => {
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: toolUse(["t1", "t2", "t3", "t4"]) },
        { type: "delay", delayMs: 200 },
        { type: "emit", message: toolOutput("t1") },
        { type: "delay", delayMs: 200 },
        { type: "emit", message: toolOutput("t2") },
        { type: "delay", delayMs: 200 },
        { type: "emit", message: toolOutput("t3") },
        { type: "delay", delayMs: 200 },
        { type: "emit", message: toolOutput("t4") },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      // The calls are 800ms behind the last output: only the outputs count.
      { stallAfterSec: 0.3 },
    );
    gateway.enqueue("run four tools");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a tool that only reports it is still running, with no output, is stalled", async () => {
    const beats: ScriptedStep[] = Array.from({ length: 20 }, (_, i) => [
      { type: "delay", delayMs: 30 } as const,
      { type: "emit", message: toolProgress("t1", i) } as const,
    ]).flat();
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: toolUse(["t1"]) },
        // Beats well inside the window for six windows, then the output.
        ...beats,
        { type: "emit", message: toolOutput("t1") },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      { stallAfterSec: 0.1 },
    );
    gateway.enqueue("build quietly");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "failed", reason: TURN_STALLED_REASON },
    ]);
  });

  test("a silent tool whose process keeps using CPU is not stalled", async () => {
    const { gateway, host } = harness(quietTool(600), {
      stallAfterSec: 0.1,
      engines: toolProcess(WORKING_CPU_TICKS),
      wrap: executing,
    });
    gateway.enqueue("build quietly");

    expect((await host.runLoop()).turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a silent tool whose process does not move is stalled", async () => {
    const { gateway, host } = harness(quietTool(10_000), {
      stallAfterSec: 0.1,
      engines: toolProcess(0),
      wrap: executing,
    });
    gateway.enqueue("wait on nothing");

    expect((await host.runLoop()).turns).toEqual([
      { turnId: "1", status: "failed", reason: TURN_STALLED_REASON },
    ]);
  });

  test("processes at work with no tool running do not hold the clock off", async () => {
    const { gateway, host } = harness(quietTool(10_000), {
      stallAfterSec: 0.1,
      engines: toolProcess(WORKING_CPU_TICKS),
    });
    gateway.enqueue("a request that never answers");

    expect((await host.runLoop()).turns).toEqual([
      { turnId: "1", status: "failed", reason: TURN_STALLED_REASON },
    ]);
  });

  test("past the turn's time limit a silent tool at work is stalled too", async () => {
    const { gateway, host } = harness(quietTool(10_000), {
      stallAfterSec: 0.1,
      timeouts: { maxTurnMs: 300 },
      engines: toolProcess(WORKING_CPU_TICKS),
      wrap: executing,
    });
    gateway.enqueue("spin");

    const started = performance.now();
    const summary = await host.runLoop();

    expect(performance.now() - started).toBeGreaterThanOrEqual(300);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "failed", reason: TURN_STALLED_REASON },
    ]);
  });

  test("a turn awaiting a person's answer is not stalled", async () => {
    const { gateway, host } = harness(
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
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      { stallAfterSec: 0.1 },
    );
    gateway.enqueue("ask first");
    const loop = host.runLoop();

    await waitFor(() => gateway.questions().length === 1, "the question");
    // Four windows with no engine activity while the person decides.
    await Bun.sleep(400);
    gateway.answer({
      request_id: gateway.requestIdFor("toolu_ls"),
      kind: "permission",
      decision: "allow",
    });

    expect((await loop).turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a control host that sends no stall time: the worker watches nothing", async () => {
    const { gateway, host } = harness([
      { type: "await-input" },
      { type: "delay", delayMs: 300 },
      { type: "emit", message: result(1) },
      { type: "await-input" },
    ]);
    gateway.enqueue("take your time");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("an engine that does not answer the interrupt ends the turn unknown, as a tool-call limit does", async () => {
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "delay", delayMs: 10_000 },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      {
        stallAfterSec: 0.05,
        timeouts: { interruptGraceMs: 10 },
        wrap: (run) =>
          Object.assign(Object.create(run) as AgentRun, {
            interrupt: async () => {},
          }),
      },
    );
    gateway.enqueue("hang");

    const summary = await host.runLoop();

    expect(summary.turns[0]?.status).toBe("outcome_unknown");
    expect(gateway.finalized[0]?.terminal.reason).toBe(
      "turn_stalled_interrupt_unanswered",
    );
  });

  test("a turn whose input has not reached the engine is not stalled", async () => {
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      {
        stallAfterSec: 0.1,
        // The input check holds the input back for three windows.
        wrap: (run) =>
          Object.assign(Object.create(run) as AgentRun, {
            holdsInput: async (uuid: string) => {
              await Bun.sleep(300);
              return run.holdsInput(uuid);
            },
          }),
      },
    );
    gateway.enqueue("slow to send");

    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(runtime.inputs).toHaveLength(1);
  });

  test("a stalled turn ends only itself", async () => {
    const { gateway, host, launched } = harness(
      [
        { type: "await-input" },
        { type: "delay", delayMs: 10_000 },
        { type: "emit", message: result(1) },
        { type: "await-input" },
        { type: "emit", message: assistant("still here") },
        { type: "emit", message: result(2) },
        { type: "await-input" },
      ],
      { stallAfterSec: 0.1 },
    );
    gateway.enqueue("hang");
    gateway.enqueue("are you there");

    const summary = await host.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "failed",
      "completed",
    ]);
    // The same engine took the next turn: nothing was drained or restarted.
    expect(launched).toHaveLength(1);
    expect(summary.outcome).toBe("idle");
    // One release, an idle one: no drain or failure was asked of it.
    expect(
      gateway.releases.map((release) => release.stop_kind ?? null),
    ).toEqual([null]);
  });
});
