import { describe, expect, test } from "bun:test";
import type { CheckpointRef, MemoryDropped } from "@werft-ai/contracts";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";

import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { scriptedRuntime, startScripted } from "./testing/scripted-engine.ts";
import { waitFor as pollFor } from "./testing/wait-for.ts";
import {
  inputUuid,
  type RuntimeRegistry,
  WorkerHost,
  type WorkerHostOptions,
} from "./worker-host.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const FOLDER = "/home/agent/.memory";
const DROPPED_LINE =
  "Your changes to these memory files in your last turn were not saved: the turn did not finish, or its changes could not be handed in, so your folder is back as it was before that turn. Make them again if they still matter:\n- MEMORY.md";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 5,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 1_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const waitFor = (condition: () => boolean, label: string): Promise<void> =>
  pollFor(condition, label, { timeoutMs: 5_000, stepMs: 2 });

/** Only the second turn reaches the engine: the first never gets its input sent. */
const SECOND_TURN_ONLY: ScriptedStep[] = [
  { type: "await-input" },
  {
    type: "emit",
    message: {
      type: "result",
      subtype: "success",
      session_id: "fake-session",
      is_error: false,
      user_message_uuid: inputUuid(SESSION_ID, "2", "msg-2"),
    } satisfies EngineMessage,
  },
  { type: "await-input" },
];

/**
 * A worker whose first turn is held in the stage before its input goes out
 * (the workspace baseline), with the input check already answered.
 */
function harness(options: { maxTurnMs?: number; earlier?: MemoryDropped }) {
  const gateway = new FakeWorkerGateway({ agentMemory: true });
  const runtime = scriptedRuntime(SECOND_TURN_ONLY);
  const started: string[] = [];
  const refs: CheckpointRef[] = [];
  const checkpoints: WorkerCheckpointPort = {
    // An attempt continuing an engine session: the one an unsent turn can checkpoint.
    restorePlan: async () => ({
      mode: "resume",
      resume: "fake-session",
      localTranscriptResume: true,
    }),
    capture: async (preparation) => {
      if (preparation.status !== "ready") return null;
      const ref: CheckpointRef = {
        revision: refs.length,
        manifest_ref: `manifests/${refs.length + 1}.json`,
        manifest_sha256: "c".repeat(64),
      };
      refs.push(ref);
      return ref;
    },
  };
  let open: () => void = () => {};
  const baseline = new Promise<void>((resolve) => {
    open = resolve;
  });
  let measured = 0;
  const memory: WorkerHostOptions["memory"] = {
    mount: async () => FOLDER,
    earlierDropped: () => options.earlier,
    turnStarts: () => {
      started.push("turn starts");
    },
    harvest: async () => ({ changed: 0, taken: 0, unread: 0 }),
    turnEnded: () => [],
    indexNotice: () => undefined,
  };
  const runtimes: RuntimeRegistry = {
    launcherFor: () => ({ start: (launch) => startScripted(runtime, launch) }),
  };
  const host = new WorkerHost({
    checkpoints,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    memory,
    runtimes,
    timeouts: { ...timeouts, maxTurnMs: options.maxTurnMs ?? 60_000 },
    workspace: noWorkspace,
    workspaceQuota: {
      enforce: "fail",
      limits: { bytes: 1_000_000, inodes: 1_000_000 },
      observer: {
        // The first measurement is the slow stage; the later ones are not.
        measureNow: async () => {
          measured += 1;
          if (measured === 1) await baseline;
          return undefined;
        },
        watch: () => () => {},
        nudge: () => {},
        onClassified: () => {},
      },
    },
  });
  return {
    gateway,
    host,
    runtime,
    open: () => open(),
    baselineAsked: () => measured > 0,
  };
}

const pause = {
  control_id: "0b6f7d1e-6a55-4c1e-9d59-2f7ad3a4c001",
  kind: "pause" as const,
  target_turn_id: null,
  issued_at: "2026-09-23T00:00:00.000Z",
};

describe("a turn whose input has not been sent", () => {
  test("an interrupt ends only that turn as interrupted, the session takes the next input, and the paths the first turn never told stay for it", async () => {
    const { gateway, host, runtime, open, baselineAsked } = harness({
      earlier: { paths: ["MEMORY.md"], more: 0 },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_write" });
    const loop = host.runLoop();
    await waitFor(baselineAsked, "first turn held before its input");
    gateway.interrupt("1");
    await waitFor(() => gateway.finalized.length >= 1, "first turn finalized");
    open();

    const summary = await loop;

    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "interrupted",
      reason: "interrupted_before_input",
    });
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    expect(summary.outcome).toBe("idle");
    expect(summary.turns.map((turn) => [turn.status, turn.reason])).toEqual([
      ["interrupted", "interrupted_before_input"],
      ["completed", null],
    ]);
    // Only the second input reached the engine, once, with what the first never told.
    expect(runtime.inputs.map((input) => input.message)).toEqual([
      `${DROPPED_LINE}\n\ntwo`,
    ]);
  });

  test("the time limit ends that turn failed with turn_timeout, none of it goes to the engine, and the release hands the unsent paths on", async () => {
    const { gateway, host, runtime } = harness({
      maxTurnMs: 40,
      earlier: { paths: ["MEMORY.md"], more: 0 },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });

    const summary = await host.runLoop();

    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "failed",
      reason: "turn_timeout",
    });
    expect(summary.outcome).toBe("idle");
    expect(runtime.inputs).toEqual([]);
    expect(gateway.releases).toHaveLength(1);
    expect(gateway.releases[0]?.memory_dropped).toEqual({
      paths: ["MEMORY.md"],
      more: 0,
    });
  });

  test("a pause that comes while the input is held up waits for the turn, which the time limit ends failed, and then commits with the unsent paths handed on", async () => {
    const { gateway, host, runtime, baselineAsked } = harness({
      maxTurnMs: 150,
      earlier: { paths: ["MEMORY.md"], more: 0 },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    const loop = host.runLoop();
    await waitFor(baselineAsked, "first turn held before its input");
    gateway.control = pause;

    const summary = await loop;

    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "failed",
      reason: "turn_timeout",
    });
    expect(summary.outcome).toBe("paused");
    expect(runtime.inputs).toEqual([]);
    expect(gateway.releases).toHaveLength(1);
    expect(gateway.releases[0]?.pause_control_id).toBe(pause.control_id);
    expect(gateway.releases[0]?.memory_dropped).toEqual({
      paths: ["MEMORY.md"],
      more: 0,
    });
  });
});
