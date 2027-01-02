import { describe, expect, test } from "bun:test";
import {
  BACKGROUND_TASKS_STOPPED_SUBTYPE,
  type ControlIntent,
  SESSION_PAUSE_REASON,
  WORKER_CHANGE_REASON,
} from "@werft-ai/contracts";
import type { AgentRun } from "@werft-ai/runtime-core";
import {
  approvalInputHash,
  type WorkerCheckpointState,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { ScriptedStep } from "@werft-ai/runtime-core/testing";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { scriptedRuntime, startScripted } from "./testing/scripted-engine.ts";
import { resultMessage } from "./testing/sdk-messages.ts";
import { waitFor } from "./testing/wait-for.ts";
import {
  type RuntimeRegistry,
  WorkerHost,
  type WorkerLogger,
} from "./worker-host.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 2_000,
  heartbeatIntervalMs: 5,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 30_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const PARK: ControlIntent = {
  control_id: "0b6f7d1e-6a55-4c1e-9d59-2f7ad3a4c0aa",
  kind: "park",
  target_turn_id: null,
  issued_at: "2026-10-27T00:00:00.000Z",
};

const PAUSE: ControlIntent = { ...PARK, kind: "pause" };

const BASH_LS = {
  input: { command: "ls --token=s3cret" },
  requestId: "sdk-ls",
  tool: "Bash",
  toolUseId: "toolu_ls",
};

/** Commits every ready capture, and keeps the worker state each was given. */
function committedOn(
  gateway: FakeWorkerGateway,
  captured: Array<WorkerCheckpointState | undefined>,
  parkBlocked?: string,
): WorkerCheckpointPort {
  return {
    restorePlan: async () => ({ mode: "new" }),
    capture: async (preparation, context) => {
      if (preparation.status !== "ready") {
        context.refused?.({
          reason: preparation.reason,
          infrastructure: false,
        });
        return null;
      }
      captured.push(context.workerState);
      const revision = (gateway.checkpointRevision ?? -1) + 1;
      return {
        revision,
        manifest_ref: `checkpoints/${revision}.json`,
        manifest_sha256: "a".repeat(64),
      };
    },
    parkBlocked: async () => parkBlocked,
  };
}

function harness(
  steps: ScriptedStep[],
  overrides: {
    engines?: EngineExitWatch;
    gateway?: FakeWorkerGateway;
    parkBlocked?: string;
    timeouts?: Partial<WorkerTimeouts>;
    wrap?: (run: AgentRun) => AgentRun;
  } = {},
) {
  const gateway = overrides.gateway ?? new FakeWorkerGateway();
  const runtime = scriptedRuntime(steps);
  const log: string[] = [];
  const logger: WorkerLogger = {
    info: (event) => log.push(event),
    warn: (event) => log.push(event),
    error: (event) => log.push(event),
  };
  const runtimes: RuntimeRegistry = {
    launcherFor: () => ({
      start: (launch) => {
        const run = startScripted(runtime, launch);
        return overrides.wrap?.(run) ?? run;
      },
    }),
  };
  const captured: Array<WorkerCheckpointState | undefined> = [];
  const host = new WorkerHost({
    checkpoints: committedOn(gateway, captured, overrides.parkBlocked),
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger,
    runtimes,
    timeouts: { ...timeouts, ...overrides.timeouts },
    workspace: noWorkspace,
    ...(overrides.engines === undefined
      ? {}
      : {
          engines: overrides.engines,
          outsideTurnCheckpoint: { stopSignalWaitMs: 50, settleWaitMs: 50 },
        }),
  });
  return { captured, gateway, host, log, runtime };
}

/**
 * A process the agent's shell left running that the engine lists as no task
 * (`nohup server &`), gone with the first of `heeds`.
 */
function leftBehind(heeds: readonly ("SIGTERM" | "SIGKILL")[]) {
  let alive = true;
  const signals: string[] = [];
  const engines: EngineExitWatch = {
    descendants: async () => (alive ? [7] : []),
    commands: async () => ["server"],
    signal: (_, signal) => {
      signals.push(signal);
      if (heeds.includes(signal)) alive = false;
    },
    exited: async () => true,
    running: [],
    kill() {},
  };
  return { engines, signals };
}

const stopNotices = (gateway: FakeWorkerGateway) =>
  gateway.events
    .map((event) => event.data as Record<string, unknown>)
    .filter((data) => data.subtype === BACKGROUND_TASKS_STOPPED_SUBTYPE);

/** One turn that asks for BASH_LS, then would finish if let through. */
function askingTurn(): ScriptedStep[] {
  return [
    { type: "await-input" },
    { type: "permissions", requests: [BASH_LS] },
    { type: "emit", message: resultMessage(SESSION_ID, 1) },
    { type: "await-input" },
  ];
}

const registered = (gateway: FakeWorkerGateway) =>
  gateway.registrations.length === 1 &&
  gateway.calls.lastIndexOf("pendingControl") >
    gateway.calls.indexOf("registerPending");

describe("WorkerHost park", () => {
  test("a drain parks a turn that waits only on a person: interrupted with its checkpoint, the request left open, its arguments kept unredacted", async () => {
    const { captured, gateway, host, log, runtime } = harness(askingTurn());
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "input_wait_parked" },
    ]);
    // The engine was told to stop, not that a person refused.
    expect(runtime.permissionDecisions).toEqual([
      {
        behavior: "deny",
        message: expect.stringContaining("set aside for a later turn"),
        interrupt: true,
      },
    ]);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    const requestId = gateway.registrations[0]?.request_id ?? "";
    expect(captured).toEqual([
      {
        pendingApprovals: [
          {
            input: BASH_LS.input,
            inputHash: approvalInputHash("Bash", BASH_LS.input),
            kind: "permission",
            requestId,
            tool: "Bash",
            toolCallId: "toolu_ls",
          },
        ],
      },
    ]);
    // Settling it would close the row the finalize parks.
    expect(gateway.settled).toEqual([]);
    // Nobody judged the cut call, so the audit hears of no judgment.
    expect(
      gateway.batches.flatMap((batch) => batch.tool_decisions ?? []),
    ).toEqual([]);
    expect(gateway.releases.map((release) => release.stop_kind)).toEqual([
      "drain",
    ]);
    expect(log).toContain("worker.turn.parking");
  });

  test("a drain applies an answer already given before it judges the turn, and lets the turn finish", async () => {
    const { gateway, host, log, runtime } = harness(askingTurn(), {
      timeouts: { answerPollIntervalMs: 60_000 },
    });
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    // No regular poll comes in time: only the drain's own one can read it.
    await waitFor(
      () => gateway.registrations.length === 1,
      "the request to register",
    );
    gateway.answer({
      request_id: gateway.registrations[0]?.request_id ?? "",
      kind: "permission",
      decision: "allow",
    });

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(runtime.permissionDecisions).toEqual([{ behavior: "allow" }]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(log).not.toContain("worker.turn.parking");
  });

  test("a drain whose turn could leave no checkpoint denies the wait as before", async () => {
    const { gateway, host, log, runtime } = harness(askingTurn(), {
      parkBlocked: "the transcript is over its limit",
    });
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(log).toContain("worker.park.unavailable");
    expect(log).not.toContain("worker.turn.parking");
    expect(runtime.permissionDecisions).toEqual([
      {
        behavior: "deny",
        message: expect.stringContaining("This worker is shutting down"),
      },
    ]);
    expect(summary.turns[0]?.reason).not.toBe("input_wait_parked");
    expect(gateway.settled.map((settled) => settled.outcome)).toEqual([
      "cancelled",
    ]);
  });

  test("a request that expires while held live ends its turn there, saved and saying why, and the same worker takes what is said next", async () => {
    const gateway = new FakeWorkerGateway();
    const register = gateway.registerPending.bind(gateway);
    gateway.registerPending = async (request) => ({
      ...(await register(request)),
      expires_in_ms: 20,
    });
    const { captured, host, runtime } = harness(
      [
        ...askingTurn(),
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
      ],
      { gateway },
    );
    gateway.enqueue("run ls");
    gateway.enqueue("go on without it");
    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "input_wait_expired" },
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
    // Nothing is left to park: the request is over.
    expect(captured[0]?.pendingApprovals).toBeUndefined();
    expect(gateway.settled.map((settled) => settled.outcome)).toEqual([
      "expired",
    ]);
    expect(runtime.permissionDecisions).toEqual([
      {
        behavior: "deny",
        message: expect.stringContaining("No answer arrived"),
        interrupt: true,
      },
    ]);
  });

  test("a request that expires ends the wait of those beside it: each is denied as such, and an answer after it is not taken", async () => {
    const gateway = new FakeWorkerGateway();
    const register = gateway.registerPending.bind(gateway);
    gateway.registerPending = async (request) => ({
      ...(await register(request)),
      ...(request.announce?.tool_use_id === BASH_LS.toolUseId
        ? { expires_in_ms: 20 }
        : {}),
    });
    const beside = {
      input: { command: "pwd" },
      requestId: "sdk-pwd",
      tool: "Bash",
      toolUseId: "toolu_pwd",
    };
    const { host, log, runtime } = harness(
      [
        { type: "await-input" },
        { type: "permissions", requests: [BASH_LS, beside] },
        { type: "delay", delayMs: 10_000 },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      {
        gateway,
        // The engine takes the interrupt only after the answer has come.
        wrap: (run) =>
          Object.assign(Object.create(run) as AgentRun, {
            interrupt: async () => {
              await Bun.sleep(150);
              return run.interrupt();
            },
          }),
      },
    );
    gateway.enqueue("run both");
    const loop = host.runLoop();
    await waitFor(
      () => log.includes("worker.turn.wait_expired"),
      "the first to expire",
    );
    gateway.answer({
      request_id: gateway.requestIdFor(beside.toolUseId),
      kind: "permission",
      decision: "allow",
    });
    const summary = await loop;

    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "input_wait_expired" },
    ]);
    expect(runtime.permissionDecisions).toEqual([
      expect.objectContaining({
        behavior: "deny",
        message: expect.stringContaining("No answer arrived"),
      }),
      expect.objectContaining({
        behavior: "deny",
        message: expect.stringContaining("Another request expired unanswered"),
      }),
    ]);
    expect(gateway.settled.map(({ outcome }) => outcome).sort()).toEqual([
      "cancelled",
      "expired",
    ]);
  });

  test("a park control cuts the turn, finalizes it parked and releases for the control", async () => {
    const { captured, gateway, host, runtime } = harness(askingTurn());
    gateway.enqueue("run ls");
    gateway.enqueue("left queued by the park");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");

    gateway.control = PARK;
    const summary = await loop;

    expect(summary.outcome).toBe("paused");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "input_wait_parked" },
    ]);
    expect(runtime.permissionDecisions[0]).toMatchObject({ interrupt: true });
    expect(captured[0]?.pendingApprovals).toHaveLength(1);
    expect(gateway.releases.map((release) => release.pause_control_id)).toEqual(
      [PARK.control_id],
    );
    expect(gateway.parkDeclines).toEqual([]);
    expect(runtime.inputs.map((input) => input.message)).toEqual(["run ls"]);
  });

  test("a pause parks a turn that waits only on a person at once, its request left open, and releases for the pause", async () => {
    const { captured, gateway, host, runtime } = harness(askingTurn());
    gateway.enqueue("run ls");
    gateway.enqueue("left queued by the pause");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");

    gateway.control = PAUSE;
    const summary = await loop;

    expect(summary.outcome).toBe("paused");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "input_wait_parked" },
    ]);
    // Nothing ran for want of an answer, and nobody is said to have refused.
    expect(runtime.permissionDecisions).toEqual([
      {
        behavior: "deny",
        message: expect.stringContaining("set aside for a later turn"),
        interrupt: true,
      },
    ]);
    expect(captured[0]?.pendingApprovals).toHaveLength(1);
    expect(gateway.settled).toEqual([]);
    expect(gateway.releases.map((release) => release.pause_control_id)).toEqual(
      [PAUSE.control_id],
    );
    expect(runtime.inputs.map((input) => input.message)).toEqual(["run ls"]);
  });

  const CUTS = {
    pause: (_: WorkerHost, gateway: FakeWorkerGateway) => {
      gateway.control = PAUSE;
    },
    drain: (host: WorkerHost) => host.drain("received SIGTERM"),
  };

  test.each([
    ["pause", "SIGTERM"],
    ["pause", "SIGKILL"],
    ["drain", "SIGTERM"],
    ["drain", "SIGKILL"],
  ] as const)(
    "a %s stops what a shell of the waiting turn left running (gone with %s), saves the turn and names what it stopped",
    async (how, heeds) => {
      const left = leftBehind([heeds]);
      const { captured, gateway, host } = harness(askingTurn(), {
        engines: left.engines,
        timeouts: { drainTimeoutMs: 6_000 },
      });
      gateway.enqueue("run ls");
      const loop = host.runLoop();
      await waitFor(() => registered(gateway), "the request to register");

      CUTS[how](host, gateway);
      const summary = await loop;

      expect(summary.turns).toEqual([
        { turnId: "1", status: "interrupted", reason: "input_wait_parked" },
      ]);
      expect(gateway.finalized[0]?.checkpoint).not.toBeNull();
      expect(captured.map((state) => state?.pendingApprovals.length)).toEqual([
        1,
      ]);
      expect(left.signals.at(-1)).toBe(heeds);
      expect(stopNotices(gateway)).toEqual([
        expect.objectContaining({
          commands: ["server"],
          reason: how === "pause" ? SESSION_PAUSE_REASON : WORKER_CHANGE_REASON,
        }),
      ]);
      // The next worker's input tells of it, so it is stored before this one
      // is gone.
      const stored = gateway.calls.lastIndexOf("appendEvents");
      expect(stored).toBeGreaterThan(gateway.calls.indexOf("finalize"));
      expect(stored).toBeLessThan(gateway.calls.indexOf("release"));
    },
  );

  test.each(["pause", "drain"] as const)(
    "a %s whose leftover process no signal ends saves nothing and leaves the turn unknown, within its time",
    async (how) => {
      const left = leftBehind([]);
      const { captured, gateway, host } = harness(askingTurn(), {
        engines: left.engines,
        timeouts: { drainTimeoutMs: 6_000 },
      });
      gateway.enqueue("run ls");
      const loop = host.runLoop();
      await waitFor(() => registered(gateway), "the request to register");

      CUTS[how](host, gateway);
      const summary = await loop;

      expect(left.signals).toEqual(["SIGTERM", "SIGKILL"]);
      expect(captured).toEqual([]);
      expect(summary.turns).toEqual([
        {
          turnId: "1",
          status: "outcome_unknown",
          reason: "interrupt_checkpoint_unavailable",
        },
      ]);
    },
  );

  test("a pause lets a working turn go on, and parks it once it asks a person", async () => {
    const { gateway, host, log } = harness([
      { type: "await-input" },
      { type: "delay", delayMs: 40 },
      ...askingTurn().slice(1),
    ]);
    gateway.enqueue("run ls");
    gateway.control = PAUSE;
    const summary = await host.runLoop();

    expect(log.indexOf("worker.pause.requested")).toBeLessThan(
      log.indexOf("worker.turn.parking"),
    );
    expect(gateway.registrations).toHaveLength(1);
    expect(summary.outcome).toBe("paused");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "input_wait_parked" },
    ]);
  });

  test("a pause taken back before the cut leaves the turn waiting on its answer", async () => {
    const { gateway, host, log, runtime } = harness(askingTurn());
    const poll = gateway.pendingControl.bind(gateway);
    gateway.pendingControl = async (request) => {
      const response = await poll(request);
      if (response.control?.kind === "pause") gateway.control = null;
      return response;
    };
    gateway.pauseRefusal = new WorkerGatewayRequestError(
      409,
      "REQUEST_STALE",
      "the pause was taken back",
      false,
    );
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");
    gateway.control = PAUSE;
    await waitFor(
      () => log.includes("worker.pause.requested"),
      "the pause to reach the worker",
    );
    await Bun.sleep(30);
    gateway.answer({
      request_id: gateway.registrations[0]?.request_id ?? "",
      kind: "permission",
      decision: "allow",
    });
    const summary = await loop;

    expect(log).not.toContain("worker.turn.parking");
    expect(runtime.permissionDecisions).toEqual([{ behavior: "allow" }]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a pause whose turn could leave no checkpoint waits for the answer as before", async () => {
    const { gateway, host, log, runtime } = harness(askingTurn(), {
      parkBlocked: "the transcript is over its limit",
    });
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");
    gateway.control = PAUSE;
    await waitFor(
      () => log.includes("worker.park.unavailable"),
      "the park to be given up",
    );
    gateway.answer({
      request_id: gateway.registrations[0]?.request_id ?? "",
      kind: "permission",
      decision: "allow",
    });
    const summary = await loop;

    expect(
      log.filter((event) => event === "worker.park.unavailable"),
    ).toHaveLength(1);
    expect(runtime.permissionDecisions).toEqual([{ behavior: "allow" }]);
    expect(summary.outcome).toBe("paused");
  });

  test("a park whose engine ends on a provider refusal keeps the park's terms: no person stopped the turn", async () => {
    // An engine that ends the turn on the refusal, not on the park's cut.
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "permissions", requests: [BASH_LS] },
        { type: "delay", delayMs: 30 },
        {
          type: "emit",
          message: {
            ...resultMessage(SESSION_ID, 1),
            is_error: true,
            terminal_reason: "api_error",
            api_error_status: 403,
            result: "API Error: 403",
          },
        },
        { type: "await-input" },
      ],
      {
        wrap: (run) =>
          Object.assign(Object.create(run) as AgentRun, {
            interrupt: async () => ({ stillQueued: [] }),
          }),
      },
    );
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");

    gateway.control = PARK;
    const summary = await loop;

    // As before the refusal had a meaning: the engine's own terminal, unparked.
    expect(summary.turns).toEqual([
      { turnId: "1", status: "failed", reason: "api_error" },
    ]);
  });

  test("a park that comes with an answer is declined before the turn is touched, and the turn goes on", async () => {
    const { gateway, host, runtime } = harness(askingTurn());
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");

    // One poll brings both: the answer is applied first.
    gateway.answer({
      request_id: gateway.registrations[0]?.request_id ?? "",
      kind: "permission",
      decision: "allow",
    });
    gateway.control = PARK;
    await waitFor(() => gateway.parkDeclines.length === 1, "the decline");
    host.drain("test over");
    const summary = await loop;

    expect(gateway.parkDeclines[0]).toMatchObject({
      pause_control_id: PARK.control_id,
      reason: "answer_applied",
    });
    expect(runtime.permissionDecisions).toEqual([{ behavior: "allow" }]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("a park that could leave no checkpoint is declined and the request keeps waiting", async () => {
    const { gateway, host, runtime } = harness(askingTurn(), {
      parkBlocked: "the transcript is over its limit",
    });
    gateway.enqueue("run ls");
    const loop = host.runLoop();
    await waitFor(() => registered(gateway), "the request to register");

    gateway.control = PARK;
    await waitFor(() => gateway.parkDeclines.length === 1, "the decline");

    expect(gateway.parkDeclines[0]?.reason).toBe("checkpoint_unavailable");
    expect(runtime.permissionDecisions).toEqual([]);
    gateway.answer({
      request_id: gateway.registrations[0]?.request_id ?? "",
      kind: "permission",
      decision: "allow",
    });
    await waitFor(
      () => runtime.permissionDecisions.length === 1,
      "the answer to land",
    );
    host.drain("test over");
    await loop;
    expect(runtime.permissionDecisions).toEqual([{ behavior: "allow" }]);
  });

  describe("a timed park blocked by a tool still running", () => {
    // The run reports a tool executing whenever it is asked whether it can park.
    const busy = (run: AgentRun): AgentRun =>
      new Proxy(run, {
        get(target, property) {
          if (property === "parkable") {
            return () => ({ ok: false, reason: "tool_executing" });
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

    async function declinesOf(gateway: FakeWorkerGateway, parks: number) {
      const { host } = harness(askingTurn(), { gateway, wrap: busy });
      gateway.enqueue("run ls");
      const loop = host.runLoop();
      await waitFor(
        () =>
          gateway.registrations.some((r) => r.timed_park === undefined) ||
          registered(gateway),
        "the request to register",
      );
      for (let index = 0; index < parks; index += 1) {
        gateway.control = {
          ...PARK,
          control_id: `0b6f7d1e-6a55-4c1e-9d59-2f7ad3a4c0${10 + index}`,
        };
        await waitFor(
          () => gateway.parkDeclines.length === index + 1,
          `decline ${index + 1}`,
        );
      }
      host.drain("test over");
      await loop;
      return gateway.parkDeclines.map((decline) => decline.reason);
    }

    test("is declined not_now to a server that took timed_park, five times, then for good", async () => {
      expect(await declinesOf(new FakeWorkerGateway(), 6)).toEqual([
        "not_now",
        "not_now",
        "not_now",
        "not_now",
        "not_now",
        "checkpoint_unavailable",
      ]);
    });

    test("is declined for good to a server older than timed_park, as before", async () => {
      const gateway = new FakeWorkerGateway();
      gateway.registerFailures.push(
        new WorkerGatewayRequestError(
          400,
          "BAD_REQUEST",
          "Unrecognized key: timed_park",
          false,
        ),
      );
      expect(await declinesOf(gateway, 1)).toEqual(["checkpoint_unavailable"]);
      expect(gateway.registrations.map((r) => r.timed_park)).toEqual([
        true,
        undefined,
      ]);
    });
  });

  test("a grant answers the first matching call once; a second is asked again, and what is left is reported unused", async () => {
    const gateway = new FakeWorkerGateway();
    const hash = approvalInputHash("Bash", BASH_LS.input);
    gateway.grants = [
      {
        request_id: "req_parked_ls",
        turn_id: "1",
        tool: "Bash",
        input_hash: hash,
        folder: ".",
      },
      {
        request_id: "req_parked_rm",
        turn_id: "1",
        tool: "Bash",
        input_hash: approvalInputHash("Bash", { command: "rm -rf out" }),
        folder: ".",
      },
    ];
    const { host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "permissions", requests: [{ ...BASH_LS, folder: "." }] },
        {
          type: "permissions",
          requests: [
            {
              ...BASH_LS,
              folder: ".",
              requestId: "sdk-ls-2",
              toolUseId: "toolu_2",
            },
          ],
        },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { gateway },
    );
    gateway.enqueue("resume with what was answered");
    const loop = host.runLoop();
    await waitFor(() => gateway.registrations.length === 1, "the second ask");
    gateway.answer({
      request_id: gateway.registrations[0]?.request_id ?? "",
      kind: "permission",
      decision: "deny",
    });
    const summary = await loop;

    expect(runtime.permissionDecisions).toEqual([
      { behavior: "allow" },
      {
        behavior: "deny",
        message: expect.stringContaining("request_denied"),
      },
    ]);
    expect(gateway.registrations[0]?.request.kind).toBe("permission");
    expect(summary.turns[0]?.status).toBe("completed");
    expect(gateway.delivered).toEqual([
      { request_id: "req_parked_ls", outcome: "grant_consumed" },
      { request_id: "req_parked_rm", outcome: "grant_unused" },
    ]);
  });

  test("a call whose arguments changed is asked again, and the grant is left unused", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.grants = [
      {
        request_id: "req_parked_ls",
        turn_id: "1",
        tool: "Bash",
        input_hash: approvalInputHash("Bash", BASH_LS.input),
        folder: ".",
      },
    ];
    const changed = {
      ...BASH_LS,
      folder: ".",
      input: { command: "ls -la" },
      requestId: "sdk-ls-changed",
      toolUseId: "toolu_changed",
    };
    const { host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "permissions", requests: [changed] },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { gateway },
    );
    gateway.enqueue("resume with what was answered");
    const loop = host.runLoop();
    await waitFor(() => gateway.registrations.length === 1, "the new ask");
    gateway.answer({
      request_id: gateway.registrations[0]?.request_id ?? "",
      kind: "permission",
      decision: "deny",
    });
    const summary = await loop;

    expect(runtime.permissionDecisions).toEqual([
      {
        behavior: "deny",
        message: expect.stringContaining("request_denied"),
      },
    ]);
    expect(summary.turns[0]?.status).toBe("completed");
    expect(gateway.delivered).toEqual([
      { request_id: "req_parked_ls", outcome: "grant_unused" },
    ]);
  });
});
