import { describe, expect, test } from "bun:test";
import type { CheckpointRef, MemoryDropped } from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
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
  "Your changes to these memory files in your last turn were not saved: the turn did not finish, or its changes could not be handed in, so your folder is back as it was before that turn, with any file you deleted in it again. Make them again if they still matter:\n- MEMORY.md";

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

/** The engine answers each of these turns' input, in order. */
function answering(...turnIds: string[]): ScriptedStep[] {
  return [
    ...turnIds.flatMap((turnId): ScriptedStep[] => [
      { type: "await-input" },
      {
        type: "emit",
        message: {
          type: "result",
          subtype: "success",
          session_id: "fake-session",
          is_error: false,
          user_message_uuid: inputUuid(SESSION_ID, turnId, `msg-${turnId}`),
        } satisfies EngineMessage,
      },
    ]),
    { type: "await-input" },
  ];
}

/** Only the second turn reaches the engine: the first never gets its input sent. */
const SECOND_TURN_ONLY = answering("2");

/**
 * A worker whose first turn is held in the stage before its input goes out
 * (the workspace baseline), with the input check already answered.
 */
function harness(options: {
  maxTurnMs?: number;
  earlier?: MemoryDropped;
  /** A new session: no engine session yet, so nothing to checkpoint before the first input. */
  fresh?: boolean;
  steps?: ScriptedStep[];
}) {
  const gateway = new FakeWorkerGateway({ agentMemory: true });
  const runtime = scriptedRuntime(options.steps ?? SECOND_TURN_ONLY);
  const started: string[] = [];
  const refs: CheckpointRef[] = [];
  /** What the port heard, in order. */
  const told: Array<"capture" | "input sent"> = [];
  const checkpoints: WorkerCheckpointPort = {
    // An attempt continuing an engine session: the one an unsent turn can checkpoint.
    restorePlan: async () =>
      options.fresh === true
        ? { mode: "new" }
        : {
            mode: "resume",
            resume: "fake-session",
            localTranscriptResume: true,
          },
    inputSent: () => {
      told.push("input sent");
    },
    capture: async (preparation) => {
      told.push("capture");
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
    folderNotice: () => undefined,
    noticeSent: () => {},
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
    told,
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

  test("its checkpoint is taken before the port hears of any input, which it hears of when the next turn's goes to the engine", async () => {
    const { gateway, host, told, open, baselineAsked } = harness({});
    gateway.enqueue("one");
    gateway.enqueue("two");
    const loop = host.runLoop();
    await waitFor(baselineAsked, "first turn held before its input");
    gateway.interrupt("1");
    await waitFor(() => gateway.finalized.length >= 1, "first turn finalized");
    open();

    await loop;

    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    expect(told).toEqual(["capture", "input sent", "capture"]);
  });

  test("the time limit ends that turn failed with turn_timeout_before_input, none of it goes to the engine, and the release hands the unsent paths on", async () => {
    const { gateway, host, runtime } = harness({
      maxTurnMs: 40,
      earlier: { paths: ["MEMORY.md"], more: 0 },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });

    const summary = await host.runLoop();

    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "failed",
      reason: "turn_timeout_before_input",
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
      reason: "turn_timeout_before_input",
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

describe("a new session's first turn whose input has not been sent", () => {
  test("an interrupt ends it interrupted with no checkpoint, the session goes on, and the next turn runs with the paths the first never told", async () => {
    const { gateway, host, runtime, open, baselineAsked } = harness({
      fresh: true,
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
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    expect(gateway.finalized[1]?.terminal).toMatchObject({
      status: "completed",
      reason: null,
    });
    expect(gateway.finalized[1]?.checkpoint).not.toBeNull();
    expect(summary.outcome).toBe("idle");
    expect(summary.turns.map((turn) => [turn.status, turn.reason])).toEqual([
      ["interrupted", "interrupted_before_input"],
      ["completed", null],
    ]);
    expect(runtime.inputs.map((input) => input.message)).toEqual([
      `${DROPPED_LINE}\n\ntwo`,
    ]);
  });

  test("the time limit ends it failed with turn_timeout_before_input and no checkpoint, and the next turn runs", async () => {
    const { gateway, host, runtime } = harness({
      fresh: true,
      maxTurnMs: 40,
      earlier: { paths: ["MEMORY.md"], more: 0 },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_write" });

    const summary = await host.runLoop();

    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "failed",
      reason: "turn_timeout_before_input",
    });
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    expect(gateway.finalized[1]?.terminal).toMatchObject({
      status: "completed",
      reason: null,
    });
    expect(summary.outcome).toBe("idle");
    expect(runtime.inputs.map((input) => input.message)).toEqual([
      `${DROPPED_LINE}\n\ntwo`,
    ]);
  });

  test("a control host that still asks every interrupted turn for a checkpoint gets the turn as outcome_unknown, as before", async () => {
    const { gateway, host, runtime, open, baselineAsked } = harness({
      fresh: true,
    });
    const finalize = gateway.finalize.bind(gateway);
    gateway.finalize = async (request) => {
      if (
        request.terminal.status === "interrupted" &&
        request.checkpoint === null
      ) {
        throw new WorkerGatewayRequestError(
          409,
          "CHECKPOINT_UNAVAILABLE",
          "Checkpoint rejected: an interrupted turn must commit a checkpoint with it",
          false,
        );
      }
      return finalize(request);
    };
    gateway.enqueue("one");
    const loop = host.runLoop();
    await waitFor(baselineAsked, "first turn held before its input");
    gateway.interrupt("1");
    await waitFor(() => gateway.finalized.length >= 1, "first turn finalized");
    open();

    const summary = await loop;

    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.finalized[0]?.terminal).toMatchObject({
      status: "outcome_unknown",
      reason: "interrupt_checkpoint_unavailable",
    });
    expect(summary.outcome).toBe("drained");
    expect(runtime.inputs).toEqual([]);
  });
});

describe("a control host that refuses a turn as ended before its input", () => {
  /** What the current control host answers a turn that wrote events. */
  function refusing(gateway: FakeWorkerGateway) {
    const finalize = gateway.finalize.bind(gateway);
    gateway.finalize = async (request) => {
      if (
        request.terminal.reason === "interrupted_before_input" ||
        request.terminal.reason === "turn_timeout_before_input"
      ) {
        throw new WorkerGatewayRequestError(
          409,
          "CHECKPOINT_UNAVAILABLE",
          "Checkpoint rejected: a turn that wrote events reached the engine",
          false,
        );
      }
      return finalize(request);
    };
  }

  const cases = [
    { name: "a time limit on a new session", fresh: true, maxTurnMs: 40 },
    {
      name: "a time limit on a continuing session",
      fresh: false,
      maxTurnMs: 40,
    },
    {
      name: "an interrupt on a continuing session",
      fresh: false,
      interrupt: true,
    },
  ];
  for (const { name, fresh, maxTurnMs, interrupt } of cases) {
    test(`${name} is finalized again as outcome_unknown and the worker drains for recovery`, async () => {
      const { gateway, host, runtime, open, baselineAsked } = harness({
        fresh,
        ...(maxTurnMs === undefined ? {} : { maxTurnMs }),
      });
      refusing(gateway);
      gateway.enqueue("one");
      const loop = host.runLoop();
      if (interrupt === true) {
        await waitFor(baselineAsked, "first turn held before its input");
        gateway.interrupt("1");
        await waitFor(() => gateway.finalized.length >= 1, "turn finalized");
        open();
      }

      const summary = await loop;

      expect(gateway.finalized).toHaveLength(1);
      expect(gateway.finalized[0]?.terminal).toMatchObject({
        status: "outcome_unknown",
        reason:
          interrupt === true
            ? "interrupt_checkpoint_unavailable"
            : "turn_timeout",
      });
      expect(gateway.finalized[0]?.checkpoint).toBeNull();
      expect(summary.outcome).toBe("drained");
      expect(runtime.inputs).toEqual([]);
    });
  }
});

/**
 * A pause read while the first turn's input is held before it goes out; the
 * input then goes to the engine as usual.
 */
async function pauseBeforeInput(fresh: boolean) {
  const { gateway, host, runtime, open, baselineAsked } = harness({
    fresh,
    steps: answering("1"),
  });
  gateway.enqueue("one");
  const loop = host.runLoop();
  await waitFor(baselineAsked, "first turn held before its input");
  gateway.control = pause;
  const polled = gateway.calls.filter(
    (call) => call === "pendingControl",
  ).length;
  await waitFor(
    () =>
      gateway.calls.filter((call) => call === "pendingControl").length > polled,
    "the pause read by the worker",
  );
  open();

  const summary = await loop;

  // Completed, so its input's receipt succeeds rather than fails.
  expect(gateway.finalized).toHaveLength(1);
  expect(gateway.finalized[0]?.terminal).toMatchObject({
    status: "completed",
    reason: null,
  });
  expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
  expect(summary.outcome).toBe("paused");
  expect(runtime.inputs.map((input) => input.message)).toEqual(["one"]);
  expect(gateway.releases).toHaveLength(1);
  expect(gateway.releases[0]?.pause_control_id).toBe(pause.control_id);
}

describe("a pause that comes before the input is sent", () => {
  test("a continuing attempt: the turn still runs as usual, and the pause commits once it has ended", () =>
    pauseBeforeInput(false));

  test("a new session: the turn still runs as usual, and the pause commits once it has ended", () =>
    pauseBeforeInput(true));
});
