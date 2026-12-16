import { describe, expect, test } from "bun:test";
import {
  isCutOffTurnReason,
  isLostWorkerTurnReason,
  type NextInputRequest,
  TURN_STORAGE_UNAVAILABLE_REASON,
} from "@werft-ai/contracts";
import type { AgentRun } from "@werft-ai/runtime-core";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";
import { installedRuntimes } from "@werft-ai/runtime-registry";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import { messageOf } from "./message-of.ts";
import { isObjectStoreUnanswered } from "./object-store.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import {
  SCRIPTED_KIND,
  scriptedRuntime,
  startScripted,
} from "./testing/scripted-engine.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { waitFor } from "./testing/wait-for.ts";
import {
  inputUuid,
  type RuntimeRegistry,
  WorkerHost,
  type WorkerLogger,
} from "./worker-host.ts";

const SESSION_ID = crypto.randomUUID();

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
  // Long enough that a turn only ends inside it by being cut.
  drainTimeoutMs: 5_000,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 5_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const session = { parent_tool_use_id: null, session_id: "fake-session" };

function assistant(text: string): EngineMessage {
  return {
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
    ...session,
  };
}

function result(turn: number): EngineMessage {
  return {
    type: "result",
    subtype: "success",
    session_id: "fake-session",
    is_error: false,
    usage: { input_tokens: 3 },
    user_message_uuid: inputUuid(SESSION_ID, String(turn), `msg-${turn}`),
  };
}

/** A mirror is bound, so every beat says what the mirror's error is. */
const mirrored: WorkerCheckpointPort = {
  ...unwiredCheckpoints,
  mirror: () => ({ persistedAt: null }),
};

function harness(
  steps: ScriptedStep[],
  checkpoints: WorkerCheckpointPort = mirrored,
  gateway = new FakeWorkerGateway({ sessionId: SESSION_ID }),
) {
  const runtime = scriptedRuntime(steps);
  let interrupts = 0;
  const runtimes: RuntimeRegistry = {
    launcherFor: () => ({
      start: (launch) => {
        const run = startScripted(runtime, launch);
        return Object.assign(Object.create(run) as AgentRun, {
          interrupt: () => {
            interrupts += 1;
            return run.interrupt();
          },
        });
      },
    }),
  };
  const host = new WorkerHost({
    checkpoints,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: silent,
    runtimes,
    timeouts,
    workspace: noWorkspace,
    eventCodecFor: () => codec,
  });
  return { gateway, host, interrupts: () => interrupts, runtime };
}

/** An S3 client's error as the store hands it on, wrapped. */
function storeError(fields: Record<string, unknown>): Error {
  const cause = Object.assign(new Error("the store's request"), fields);
  return new Error("Transcript write failed", { cause });
}

const recordedMirrorError = (gateway: FakeWorkerGateway) =>
  gateway.heartbeats.some(
    (beat) => (beat.transcript?.mirror_error ?? null) !== null,
  );

describe("WorkerHost whose mirror lost a batch to a storage outage", () => {
  test("the turn in flight ends storage_unavailable and the worker drains, with no mirror error recorded against the session", async () => {
    let captures = 0;
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: assistant("working") },
        // Far past the test: only a cut ends this turn.
        { type: "delay", delayMs: 60_000 },
        { type: "emit", message: result(1) },
        { type: "await-input" },
        { type: "emit", message: result(2) },
        { type: "await-input" },
      ],
      {
        ...mirrored,
        capture: async () => {
          captures += 1;
          return null;
        },
      },
    );
    gateway.enqueue("work while the store is away");
    gateway.enqueue("never run here");

    const running = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "the turn to start");
    host.transcriptLost("status 503", true);
    const summary = await running;

    expect(summary.outcome).toBe("drained");
    expect(summary.turns).toEqual([
      {
        turnId: "1",
        status: "failed",
        reason: TURN_STORAGE_UNAVAILABLE_REASON,
      },
    ]);
    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.finalized[0]?.terminal.status).toBe("failed");
    expect(gateway.finalized[0]?.terminal.reason).toBe("storage_unavailable");
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    // No capture is started against the store that is away.
    expect(captures).toBe(0);
    // The second input stays queued for the worker that restores the last
    // checkpoint; this one cannot checkpoint what it would do.
    expect(runtime.inputs).toHaveLength(1);
    // A recorded mirror error would refuse the session's next input.
    expect(recordedMirrorError(gateway)).toBe(false);
    expect(gateway.releases).toHaveLength(1);
  });

  test("a turn the engine had finished is not reported completed: its capture is given up and it ends storage_unavailable", async () => {
    let capturing = 0;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: assistant("done") },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      {
        ...mirrored,
        // Waits on the held batch, as a capture does, and never gets it.
        capture: () => {
          capturing += 1;
          return new Promise(() => {});
        },
      },
    );
    gateway.enqueue("finish while the store is away");

    const running = host.runLoop();
    await waitFor(() => capturing === 1, "the turn's capture to start");
    host.transcriptLost("status 503", true);
    const summary = await running;

    expect(summary.outcome).toBe("drained");
    expect(summary.turns).toEqual([
      {
        turnId: "1",
        status: "failed",
        reason: TURN_STORAGE_UNAVAILABLE_REASON,
      },
    ]);
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    // Nothing is captured again on the way out.
    expect(capturing).toBe(1);
    expect(recordedMirrorError(gateway)).toBe(false);
  });

  test("with no turn in flight the worker drains and captures nothing more", async () => {
    let captures = 0;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      {
        ...mirrored,
        capture: async () => {
          captures += 1;
          return null;
        },
      },
    );
    gateway.enqueue("a turn before the outage");

    const running = host.runLoop();
    await waitFor(() => gateway.finalized.length === 1, "the turn to end");
    const before = captures;
    host.transcriptLost("status 503", true);
    const summary = await running;

    expect(summary.outcome).toBe("drained");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(captures).toBe(before);
    expect(recordedMirrorError(gateway)).toBe(false);
  });

  test("a turn a person is already stopping ends as a stop with no checkpoint does, not storage_unavailable", async () => {
    let capturing = 0;
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: assistant("working") },
        { type: "delay", delayMs: 60_000 },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ],
      {
        ...mirrored,
        capture: () => {
          capturing += 1;
          return new Promise(() => {});
        },
      },
    );
    gateway.enqueue("stopped while the store is away");

    const running = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "the turn to start");
    gateway.interrupt("1");
    await waitFor(() => capturing === 1, "the stopped turn's capture to start");
    host.transcriptLost("status 503", true);
    const summary = await running;

    expect(summary.turns).toEqual([
      {
        turnId: "1",
        status: "outcome_unknown",
        reason: "interrupt_checkpoint_unavailable",
      },
    ]);
  });

  test("an input the gateway handed out before the batch was lost is not run", async () => {
    // Turn 2 is taken off the queue first, and its answer held until the
    // batch is lost: delivered on the server, late at the worker.
    let lost = false;
    const gateway = new (class extends FakeWorkerGateway {
      polls = 0;
      override async nextInput(request: NextInputRequest) {
        this.polls += 1;
        const answer = await super.nextInput(request);
        if (this.polls === 2) await waitFor(() => lost, "the batch to be lost");
        return answer;
      }
    })({ sessionId: SESSION_ID });
    const { host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: result(1) },
        { type: "await-input" },
        { type: "emit", message: result(2) },
        { type: "await-input" },
      ],
      mirrored,
      gateway,
    );
    gateway.enqueue("first");
    gateway.enqueue("second");

    const running = host.runLoop();
    await waitFor(() => gateway.polls === 2, "the second input's poll");
    host.transcriptLost("status 503", true);
    lost = true;
    const summary = await running;

    expect(summary.outcome).toBe("drained");
    expect(summary.turns.map((turn) => turn.turnId)).toEqual(["1"]);
    // Handed out, never sent: left open for the reconciler.
    expect(runtime.inputs).toHaveLength(1);
    expect(gateway.finalized.map((request) => request.turn_id)).toEqual(["1"]);
  });

  test("a batch lost to anything else is the mirror error it always was, and stays one through an outage after it", async () => {
    const { gateway, host, runtime } = harness([
      { type: "await-input" },
      { type: "emit", message: assistant("working") },
      { type: "delay", delayMs: 50 },
      { type: "emit", message: result(1) },
      { type: "await-input" },
    ]);
    gateway.enqueue("work while the store refuses");

    const running = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "the turn to start");
    host.transcriptLost("status 403", false);
    host.transcriptLost("status 503", true);
    const summary = await running;

    expect(summary.outcome).toBe("drained");
    expect(
      gateway.heartbeats.some(
        (beat) => beat.transcript?.mirror_error?.includes("403") === true,
      ),
    ).toBe(true);
    expect(
      summary.turns.some(
        (turn) => turn.reason === TURN_STORAGE_UNAVAILABLE_REASON,
      ),
    ).toBe(false);
  });

  test.each([
    [
      "answered 500",
      { name: "InternalError", $metadata: { httpStatusCode: 500 } },
      false,
    ],
    [
      "answered 503",
      { name: "SlowDown", $metadata: { httpStatusCode: 503 } },
      false,
    ],
    ["answered 429", { $metadata: { httpStatusCode: 429 } }, false],
    ["answered 408", { $metadata: { httpStatusCode: 408 } }, false],
    [
      "answered 502 itself",
      { $metadata: { httpStatusCode: 502 }, $response: { headers: {} } },
      false,
    ],
    [
      "was never reached, as the route's marked 502 says,",
      {
        $metadata: { httpStatusCode: 502 },
        $response: { headers: { "x-werft-upstream-unreached": "1" } },
      },
      true,
    ],
    ["no answer in time", { name: "TimeoutError", $metadata: {} }, true],
    ["connection cut", { code: "ECONNRESET" }, true],
  ] as const)(
    "a batch lost to a store that %s ends storage_unavailable only when the store gave no answer",
    async (_label, fields, unanswered) => {
      const { gateway, host, runtime } = harness([
        { type: "await-input" },
        { type: "emit", message: assistant("working") },
        // Ends on its own only for a mirror error, which lets it finish.
        { type: "delay", delayMs: 300 },
        { type: "emit", message: result(1) },
        { type: "await-input" },
      ]);
      gateway.enqueue("work while the store fails");

      const running = host.runLoop();
      await waitFor(() => runtime.inputs.length === 1, "the turn to start");
      // As composition tells the host of a batch the store lost.
      const error = storeError(fields);
      host.transcriptLost(messageOf(error), isObjectStoreUnanswered(error));
      const summary = await running;

      expect(summary.outcome).toBe("drained");
      expect(summary.turns[0]?.reason === TURN_STORAGE_UNAVAILABLE_REASON).toBe(
        unanswered,
      );
      // The mirror error is what refuses the session's next input (409).
      expect(recordedMirrorError(gateway)).toBe(!unanswered);
    },
  );

  test("the cut interrupts the engine once: a second loss and the drain after it send no other interrupt", async () => {
    const { gateway, host, interrupts, runtime } = harness([
      { type: "await-input" },
      { type: "emit", message: assistant("working") },
      { type: "delay", delayMs: 60_000 },
      { type: "emit", message: result(1) },
      { type: "await-input" },
    ]);
    gateway.enqueue("work while the store is away");

    const running = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "the turn to start");
    host.transcriptLost("request timed out", true);
    host.transcriptLost("request timed out", true);
    const summary = await running;

    expect(summary.turns[0]?.reason).toBe(TURN_STORAGE_UNAVAILABLE_REASON);
    expect(interrupts()).toBe(1);
  });

  test("storage_unavailable is a cut-off turn a person goes on from, and no lost-worker turn", () => {
    expect(isCutOffTurnReason(TURN_STORAGE_UNAVAILABLE_REASON)).toBe(true);
    expect(isLostWorkerTurnReason(TURN_STORAGE_UNAVAILABLE_REASON)).toBe(false);
  });
});
