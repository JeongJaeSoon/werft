import { describe, expect, test } from "bun:test";
import type { MemoryFilesRequest } from "@werft-ai/contracts";
import type { AgentInput, RuntimeEvent } from "@werft-ai/runtime-core";
import type { WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { WorkerHost, type WorkerHostOptions } from "./worker-host.ts";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const FOLDER = "/home/agent/.memory";

/** A host whose memory port and launcher write what they are asked into `seen`. */
function setup(
  options: {
    agentMemory?: true;
    mount?: () => Promise<string>;
    turnEnded?: () => void;
    port?: false;
  } = {},
) {
  const gateway = new FakeWorkerGateway(
    options.agentMemory === true ? { agentMemory: true } : {},
  );
  const run = new ScriptedRun();
  const seen: string[] = [];
  const scopes: MemoryFilesRequest[] = [];
  const warned: string[] = [];
  const memory: WorkerHostOptions["memory"] = {
    mount: async (scope) => {
      scopes.push(scope);
      seen.push("mount");
      return (options.mount ?? (async () => FOLDER))();
    },
    turnStarts: (access) => {
      seen.push(`turn starts ${access}`);
    },
    turnEnded: () => {
      seen.push("turn ended");
      options.turnEnded?.();
    },
  };
  run.onSend = (sent: AgentInput) => {
    seen.push(`input ${sent.message}`);
    run.push({
      type: "turn.ended",
      turn: {
        isError: false,
        abortedByStop: false,
        budgetExceeded: false,
        engineResult: { outcome: "done" },
        cost: { countRestarted: false, unknown: true },
        inputs: [sent.uuid],
      },
    } satisfies RuntimeEvent);
  };
  const worker = new WorkerHost({
    checkpoints: { restorePlan: async () => ({ mode: "new" }) } as never,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: {
      info() {},
      warn: (event) => {
        warned.push(event);
      },
      error() {},
    },
    runtimes: {
      launcherFor: () => ({
        start: (launch) => {
          seen.push(`engine at ${launch.memoryDirectory}`);
          return run;
        },
      }),
    },
    timeouts,
    workspace: noWorkspace,
    ...(options.port === false ? {} : { memory }),
  });
  return { gateway, worker, seen, scopes, warned };
}

describe("the agent's memory folder through the worker host", () => {
  test("a claim that names it: laid out before the engine starts, the engine given its place, each turn told its access before its input and settled after", async () => {
    const { gateway, worker, seen, scopes } = setup({ agentMemory: true });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    // An input from a control host that says nothing of it.
    gateway.enqueue("three");
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(seen).toEqual([
      "mount",
      `engine at ${FOLDER}`,
      "turn starts read_write",
      "input one",
      "turn ended",
      "turn starts read_only",
      "input two",
      "turn ended",
      "turn starts undefined",
      "input three",
      "turn ended",
    ]);
    // Asked for with the attempt's own scope, outside any turn.
    expect(scopes).toEqual([
      {
        session_id: "11111111-1111-4111-8111-111111111111",
        turn_id: null,
        attempt_id: "att_fake",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
      },
    ]);
  });

  test("a claim that names none, or a worker with no way to lay one out, starts the engine with its memory off and tells no turn anything", async () => {
    for (const options of [{}, { agentMemory: true, port: false }] as const) {
      const { gateway, worker, seen } = setup(options);
      gateway.enqueue("one", { memoryAccess: "read_write" });
      await worker.runLoop();
      expect(seen).toEqual(["engine at undefined", "input one"]);
    }
  });

  test("a folder that cannot be laid out is left out: the engine starts with its memory off, and the turn runs", async () => {
    const { gateway, worker, seen, warned } = setup({
      agentMemory: true,
      mount: async () => {
        throw new Error("the gateway answered 503");
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    const summary = await worker.runLoop();

    expect(seen).toEqual(["mount", "engine at undefined", "input one"]);
    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
    expect(warned).toContain("worker.memory.not_mounted");
  });

  test("a folder that cannot be put back after a turn fails nothing: the turn keeps its outcome and the next one runs", async () => {
    const { gateway, worker, warned } = setup({
      agentMemory: true,
      turnEnded: () => {
        throw new Error("EACCES");
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_only" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(gateway.finalized.map((f) => f.terminal.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      warned.filter((event) => event === "worker.memory.not_restored"),
    ).toHaveLength(2);
  });
});
