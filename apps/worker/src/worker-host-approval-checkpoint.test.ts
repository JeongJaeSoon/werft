import { describe, expect, test } from "bun:test";
import {
  type CheckpointRef,
  type RuntimeConfig,
  type SessionEvent,
  sessionEventSchema,
} from "@werft-ai/contracts";
import {
  type AgentInput,
  approvalInputHash,
  type RuntimeEvent,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";

import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { waitFor } from "./testing/wait-for.ts";
import { WorkerHost } from "./worker-host.ts";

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

const REF: CheckpointRef = {
  revision: 0,
  manifest_ref: "checkpoints/0/approval.json",
  manifest_sha256: "a".repeat(64),
};

/** A run that takes approval-wait checkpoints, and is ready to. */
function checkpointingRun(): ScriptedRun {
  const run = new ScriptedRun();
  run.capabilities = {
    ...run.capabilities,
    effective: { ...run.capabilities.effective, approvalCheckpoint: true },
  };
  run.approvalWait = {
    status: "ready",
    checkpoint: { engine: "scripted", resume: "s-1", sdkVersion: "0" },
  };
  return run;
}

function host(
  run: ScriptedRun,
  capture: WorkerCheckpointPort["capture"],
  approvalCheckpointMs?: number,
  runtimeConfig?: RuntimeConfig,
) {
  const gateway = new FakeWorkerGateway(
    runtimeConfig === undefined ? {} : { runtimeConfig },
  );
  const log: string[] = [];
  const worker = new WorkerHost({
    checkpoints: { restorePlan: async () => ({ mode: "new" }), capture },
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: {
      info: (event) => log.push(event),
      warn: (event) => log.push(event),
      error: (event) => log.push(event),
    },
    runtimes: { launcherFor: () => ({ start: () => run }) },
    timeouts,
    workspace: noWorkspace,
    ...(approvalCheckpointMs === undefined ? {} : { approvalCheckpointMs }),
  });
  return { gateway, log, worker };
}

function ask(
  run: ScriptedRun,
  sent: AgentInput,
  id: string,
  refused?: { verdict: "blocked"; reason: string },
): void {
  const input = { command: `run ${id}` };
  run.push(
    {
      type: "public",
      event: sessionEventSchema.parse({
        id,
        event: "system",
        data: { type: "system", subtype: "tool_call", call: id },
      }) as SessionEvent,
      inputs: [sent.uuid],
    },
    { type: "tool.called", toolCallId: id, tool: "shell" },
    {
      type: "approval.requested",
      request: {
        localId: `local-${id}`,
        toolCallId: id,
        tool: { name: "shell", input },
        inputHash: approvalInputHash("shell", input),
        askedAt: performance.now(),
        kind: "permission",
        display: input,
        ...(refused === undefined ? {} : { classifier: refused }),
      },
    },
  );
}

function finish(run: ScriptedRun, sent: AgentInput): void {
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
}

/** Starts a turn that asks once, and returns once the request is registered. */
async function waiting(
  run: ScriptedRun,
  gateway: FakeWorkerGateway,
  worker: WorkerHost,
  registrations = 1,
) {
  let sent: AgentInput | undefined;
  run.onSend = (input) => {
    sent = input;
    ask(run, input, "c1");
  };
  gateway.enqueue("go");
  const loop = worker.runLoop();
  await waitFor(
    () => gateway.registrations.length === registrations,
    "the registration",
  );
  const end = async () => {
    if (sent !== undefined) finish(run, sent);
    await loop;
  };
  return { end };
}

describe("WorkerHost approval-wait checkpoints", () => {
  test("registers the request with the checkpoint, then voids it before the next tool starts", async () => {
    const run = checkpointingRun();
    const { gateway, worker } = host(run, async () => REF);
    const { end } = await waiting(run, gateway, worker);

    expect(gateway.registrations[0]?.checkpoint).toEqual({
      ...REF,
      answers_through: 0,
    });
    await waitFor(() => run.heldApprovalLeases === 0, "the lease release");
    expect(run.admissionGuard).toBeDefined();
    expect(gateway.invalidations).toEqual([]);

    expect(await run.admit("c2")).toBe(true);
    expect(gateway.invalidations.map((entry) => entry.manifest_ref)).toEqual([
      REF.manifest_ref,
    ]);
    // Void once: later admissions pass straight through.
    expect(run.admissionGuard).toBeUndefined();
    await end();
  });

  test("a call auto mode refused registers with a checkpoint only under a server that parks such a wait; under any other none is tried", async () => {
    // The scripted run negotiates no auto mode; the switches are the claim's.
    const asksOf = (parks: boolean): RuntimeConfig => ({
      model: "fake-model",
      tools: [],
      permission_mode: "default",
      provider: {
        kind: "anthropic",
        endpoint: "http://127.0.0.1:4000",
        auth: { kind: "egress_token", token: crypto.randomUUID() },
      },
      classifier_approval: true,
      ...(parks ? { classifier_park: true as const } : {}),
    });
    for (const parks of [false, true]) {
      const run = checkpointingRun();
      let captures = 0;
      const { gateway, worker } = host(
        run,
        async () => {
          captures += 1;
          return REF;
        },
        undefined,
        asksOf(parks),
      );
      let sent: AgentInput | undefined;
      run.onSend = (input) => {
        sent = input;
        ask(run, input, "c1", { verdict: "blocked", reason: "Looks risky" });
      };
      gateway.enqueue("go");
      const loop = worker.runLoop();
      await waitFor(
        () => gateway.registrations.length === 1,
        "the registration",
      );

      if (parks) {
        expect(gateway.registrations[0]?.checkpoint).toEqual({
          ...REF,
          answers_through: 0,
        });
      } else {
        expect(gateway.registrations[0]).not.toHaveProperty("checkpoint");
        expect(gateway.registrations[0]).not.toHaveProperty(
          "checkpoint_failure",
        );
      }
      expect(captures).toBe(parks ? 1 : 0);
      await waitFor(() => run.heldApprovalLeases === 0, "the lease release");
      if (sent !== undefined) finish(run, sent);
      await loop;
    }
  });

  test("refuses the next tool when the checkpoint cannot be voided", async () => {
    const run = checkpointingRun();
    const { gateway, worker } = host(run, async () => REF);
    const { end } = await waiting(run, gateway, worker);
    await waitFor(() => run.admissionGuard !== undefined, "the guard");
    gateway.invalidationFailure = new Error("connection reset");

    expect(await run.admit("c2")).toBe(false);
    expect(run.admissionGuard).toBeDefined();

    gateway.invalidationFailure = undefined;
    expect(await run.admit("c2")).toBe(true);
    expect(gateway.invalidations).toHaveLength(1);
    await end();
  });

  test("registers without a checkpoint when the capture runs past the deadline", async () => {
    const run = checkpointingRun();
    const { gateway, log, worker } = host(run, () => new Promise(() => {}), 20);
    const { end } = await waiting(run, gateway, worker);

    expect(gateway.registrations[0]?.checkpoint).toBeUndefined();
    expect(gateway.registrations[0]?.checkpoint_failure).toBe(
      "capture_timed_out",
    );
    expect(run.heldApprovalLeases).toBe(0);
    expect(run.admissionGuard).toBeUndefined();
    expect(log).toContain("worker.approval_checkpoint.skipped");
    await end();
  });

  test("a capture past the deadline is told it was given up, so its uploads stop waiting", async () => {
    const run = checkpointingRun();
    let given: AbortSignal | undefined;
    const { gateway, worker } = host(
      run,
      (_preparation, context) => {
        given = context.abandoned;
        return new Promise(() => {});
      },
      20,
    );
    const { end } = await waiting(run, gateway, worker);

    expect(gateway.registrations[0]?.checkpoint_failure).toBe(
      "capture_timed_out",
    );
    expect(given?.aborted).toBe(true);
    await end();
  });

  test("registers saying so when the capture takes no checkpoint", async () => {
    const run = checkpointingRun();
    const { gateway, worker } = host(run, async () => null);
    const { end } = await waiting(run, gateway, worker);

    expect(gateway.registrations[0]?.checkpoint).toBeUndefined();
    expect(gateway.registrations[0]?.checkpoint_failure).toBe("capture_failed");
    expect(run.heldApprovalLeases).toBe(0);
    await end();
  });

  test("registers saying so when the capture throws", async () => {
    const run = checkpointingRun();
    const { gateway, worker } = host(run, async () => {
      throw new Error(
        "The transcript mirror failed and the gateway did not record it",
      );
    });
    const { end } = await waiting(run, gateway, worker);

    expect(gateway.registrations[0]?.checkpoint).toBeUndefined();
    expect(gateway.registrations[0]?.checkpoint_failure).toBe("capture_failed");
    expect(run.heldApprovalLeases).toBe(0);
    await end();
  });

  test("registers with nothing to say when no capture is tried", async () => {
    const run = checkpointingRun();
    // The run is not at a point it can be captured: no lease is granted.
    run.approvalWait = undefined;
    let captures = 0;
    const { gateway, worker } = host(run, async () => {
      captures += 1;
      return REF;
    });
    const { end } = await waiting(run, gateway, worker);

    expect(captures).toBe(0);
    expect(gateway.registrations[0]).not.toHaveProperty("checkpoint");
    expect(gateway.registrations[0]).not.toHaveProperty("checkpoint_failure");
    await end();
  });

  test("registers again without the checkpoint when the gateway refuses it", async () => {
    const run = checkpointingRun();
    const { gateway, worker } = host(run, async () => REF);
    gateway.registerFailures.push(
      new WorkerGatewayRequestError(
        409,
        "CHECKPOINT_UNAVAILABLE",
        "manifest missing",
        false,
      ),
    );
    const { end } = await waiting(run, gateway, worker, 2);

    expect(gateway.registrations.map((entry) => entry.checkpoint)).toEqual([
      { ...REF, answers_through: 0 },
      undefined,
    ]);
    expect(
      gateway.registrations.map((entry) => entry.checkpoint_failure),
    ).toEqual([undefined, "verification_failed"]);
    await waitFor(() => run.heldApprovalLeases === 0, "the lease release");
    // Nothing committed it, so nothing guards the next tool.
    expect(run.admissionGuard).toBeUndefined();
    await end();
  });

  test("takes no checkpoint for a run that does not negotiate them", async () => {
    const run = checkpointingRun();
    run.capabilities = {
      ...run.capabilities,
      effective: { ...run.capabilities.effective, approvalCheckpoint: false },
    };
    let captures = 0;
    const { gateway, worker } = host(run, async () => {
      captures += 1;
      return REF;
    });
    const { end } = await waiting(run, gateway, worker);

    expect(gateway.registrations[0]?.checkpoint).toBeUndefined();
    expect(captures).toBe(0);
    await end();
  });

  test("tells the capture it runs at an approval wait, and the turn's end capture that it does not", async () => {
    const run = checkpointingRun();
    run.capabilities = {
      ...run.capabilities,
      effective: { ...run.capabilities.effective, checkpoint: true },
    };
    const points: Array<string | undefined> = [];
    const { gateway, worker } = host(run, async (_preparation, context) => {
      points.push(context.point);
      return REF;
    });
    const { end } = await waiting(run, gateway, worker);
    await end();

    expect(points).toEqual(["approval_wait", undefined]);
  });
});
