import { expect, test } from "bun:test";
import type { WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { WorkerHost } from "./worker-host.ts";
import type { RuntimeLaunch } from "./worker-host-types.ts";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 2,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

test("each message asks for its repository's versions, and both the agent and the conversation hear what came of them", async () => {
  const gateway = new FakeWorkerGateway();
  const outcomes = [
    {
      kind: "kept",
      tool: "node",
      file: ".nvmrc",
      asked: "22",
      version: "26.15.1",
      because: "too_slow",
    },
  ] as const;
  const read: string[][] = [];
  let launched: RuntimeLaunch | undefined;
  let asked = 0;
  let stopped = 0;
  const run = new ScriptedRun();
  run.onSend = (input) => {
    read.push([...(launched?.takeNotes?.() ?? [])]);
    run.push({
      type: "turn.ended",
      turn: {
        isError: false,
        abortedByStop: false,
        budgetExceeded: false,
        engineResult: { outcome: "done" },
        cost: { countRestarted: false, unknown: true },
        inputs: [input.uuid],
      },
    });
  };
  const worker = new WorkerHost({
    checkpoints: {
      ...unwiredCheckpoints,
      restorePlan: async () => ({ mode: "new" }),
    },
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    runtimes: {
      launcherFor: () => ({
        start: (launch) => {
          launched = launch;
          return run;
        },
      }),
    },
    timeouts,
    tools: {
      turnStarts: (report) => {
        asked += 1;
        // The same words again are told again.
        report({ outcomes, more: 2, note: "node 26.15.1 runs instead." });
      },
      beforeCommand: async () => {},
      stop: () => {
        stopped += 1;
      },
    },
    workspace: noWorkspace,
  });
  gateway.enqueue("hello");
  gateway.enqueue("again");
  await worker.runLoop();

  expect(asked).toBe(2);
  expect(read).toEqual([
    ["node 26.15.1 runs instead."],
    ["node 26.15.1 runs instead."],
  ]);
  expect(stopped).toBe(1);
  const told = gateway.events.filter(
    ({ event, data }) =>
      event === "system" &&
      (data as { subtype?: string }).subtype === "tool_versions",
  );
  expect(told.map(({ data }) => data)).toEqual([
    { type: "system", subtype: "tool_versions", outcomes, more: 2 },
    { type: "system", subtype: "tool_versions", outcomes, more: 2 },
  ] as never);
});
