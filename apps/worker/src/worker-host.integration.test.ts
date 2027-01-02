import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import type { CheckpointRef, RuntimeConfig } from "@werft-ai/contracts";
import type {
  CheckpointPreparation,
  RuntimeProcessObserver,
} from "@werft-ai/runtime-core";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";

import type { RuntimeResumePlan, WorkerCheckpointPort } from "./checkpoint.ts";
import { runtimeStart } from "./composition.ts";
import type { WorkerTimeouts } from "./config.ts";
import { EngineProcesses } from "./engine-processes.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { waitFor as pollFor } from "./testing/wait-for.ts";
import {
  inputUuid,
  type RuntimeRegistry,
  WorkerHost,
  type WorkerLogger,
} from "./worker-host.ts";

const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const MODEL = "claude-sonnet-4-5";

const silent: WorkerLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 50,
  claimTimeoutMs: 5_000,
  drainTimeoutMs: 5_000,
  heartbeatIntervalMs: 60_000,
  idleTimeoutMs: 300,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 100,
  questionTimeoutMs: 5_000,
  requestTimeoutMs: 5_000,
  startupTimeoutMs: 60_000,
};

/**
 * Stands in for CheckpointService: it records the engine handle a
 * finished turn could be resumed from, and hands back the plan the next
 * process should open with. It commits nothing, because a finalize carrying a
 * checkpoint is still refused.
 */
class RecordingCheckpoints implements WorkerCheckpointPort {
  resumeHandle: string | undefined;
  readonly preparations: CheckpointPreparation[] = [];

  constructor(private readonly plan: RuntimeResumePlan) {}

  async restorePlan(): Promise<RuntimeResumePlan> {
    return this.plan;
  }

  async capture(preparation: CheckpointPreparation): Promise<null> {
    this.preparations.push(preparation);
    if (preparation.status === "ready") {
      this.resumeHandle = preparation.checkpoint.resume;
    }
    return null;
  }
}

/** The installed runtime, launched the way composition launches it. */
function sdkRuntimes(
  endpoint: string,
  home: string,
  workspace: string,
  processes: RuntimeProcessObserver,
): RuntimeRegistry {
  const module = realRuntimeFor("claude_agent_sdk");
  const runtime = module.createRuntime({
    processObserver: processes,
    stateDir: home,
  });
  // The fake server stands in for the proxy's route too.
  const host = {
    egressCredentialUrl: endpoint.replace(/\/$/, ""),
    runtime: {
      claudeConfigDir: home,
      cwd: workspace,
      home,
      providerMaxRetries: 0,
    },
  };
  return {
    launcherFor: () => ({
      // What to run comes from the claim, as in composition.
      start: (launch) => runtime.start(runtimeStart(host, module, launch)),
    }),
  };
}

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

describe("WorkerHost against the actual Claude SDK", () => {
  test("carries a session across two turns and resumes it in a new process", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "94s-122-" });
    const { home, workspace } = isolated;
    server = startFakeAnthropicServer((_request, index) =>
      textReply(`turn-${index + 1}`),
    );
    const spawned: number[] = [];
    const exited: number[] = [];
    const trail: string[] = [];
    const recording: WorkerLogger = {
      info: (event) => trail.push(event),
      warn: (event) => trail.push(event),
      error: (event) => trail.push(event),
    };
    // What composition wires: the host confirms the PID is gone from this.
    const engines = new EngineProcesses();
    const registry = (): RuntimeRegistry =>
      sdkRuntimes(server?.url ?? "", home, workspace, {
        onSpawn: (pid, kill) => {
          spawned.push(pid);
          engines.onSpawn(pid, kill);
        },
        onExit: (pid) => {
          exited.push(pid);
          engines.onExit(pid);
        },
      });

    const runtimeConfig: RuntimeConfig = {
      model: MODEL,
      tools: [],
      permission_mode: "default",
      provider: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "egress_token", token: "placeholder-local" },
      },
    };

    // First process: claim, two turns, release.
    const firstGateway = new FakeWorkerGateway({
      runtimeConfig,
      sessionId: SESSION_ID,
    });
    const firstCheckpoints = new RecordingCheckpoints({ mode: "new" });
    firstGateway.enqueue("first turn");
    firstGateway.enqueue("second turn");
    const first = new WorkerHost({
      checkpoints: firstCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      engines,
      gateway: firstGateway,
      logger: recording,
      runtimes: registry(),
      timeouts,
      // The scratch directory is no checkout; preparing one is workspace.test.ts's.
      workspace: noWorkspace,
    });

    const firstSummary = await first.runLoop();

    expect(firstSummary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(server.requests).toHaveLength(2);
    // One engine process served both turns.
    expect(spawned).toHaveLength(1);
    // Every input carried the uuid derived from the delivery it came from.
    const sent = firstGateway.events
      .filter((event) => event.event === "result")
      .map((event) => event.data);
    expect(sent).toHaveLength(2);
    // Each turn's events from its input's queued lifecycle to its result; the
    // input's completed lifecycle comes after the terminal, under no turn.
    const turnOf = new Map(
      firstGateway.batches.flatMap((batch) =>
        batch.events.map((event) => [event.source_sequence, batch.turn_id]),
      ),
    );
    expect(
      firstGateway.events.map((event) => turnOf.get(event.source_sequence)),
    ).toEqual(["1", "1", "1", "1", "1", null, "2", "2", "2", "2", "2", null]);
    expect(firstGateway.finalized.map((call) => call.finalize_key)).toEqual([
      "att_fake:1",
      "att_fake:2",
    ]);
    expect(inputUuid(SESSION_ID, "1", "msg-1")).not.toBe(
      inputUuid(SESSION_ID, "2", "msg-2"),
    );
    expect(firstGateway.releases).toHaveLength(1);
    // The host did not leave until it saw the engine's PID exit.
    expect(exited).toEqual(spawned);
    expect(trail).toContain("worker.engine.exited");
    expect(trail.indexOf("worker.engine.exited")).toBeLessThan(
      trail.indexOf("worker.released"),
    );

    // The engine session the next process has to continue.
    const resume = firstCheckpoints.resumeHandle;
    expect(resume).toBeString();
    if (resume === undefined) throw new Error("No engine session was captured");

    // Second process: a fresh host, opening the same engine session.
    const secondGateway = new FakeWorkerGateway({
      runtimeConfig,
      sessionId: SESSION_ID,
      attemptId: "att_fake_2",
      // Turn numbering is session-scoped, so a new process continues it; a
      // repeat of turn 1 would carry a uuid the engine already consumed.
      firstTurn: 3,
    });
    secondGateway.enqueue("third turn, after the restart");
    const second = new WorkerHost({
      checkpoints: new RecordingCheckpoints({
        mode: "resume",
        resume,
        // The transcript is on this container's own disk; a real restore binds
        // a revision-scoped mirror instead.
        localTranscriptResume: true,
      }),
      execution: { bootstrapNonce: "wln_test", generation: 2, id: "exec-1" },
      engines,
      gateway: secondGateway,
      logger: silent,
      runtimes: registry(),
      timeouts,
      // The scratch directory is no checkout; preparing one is workspace.test.ts's.
      workspace: noWorkspace,
    });

    const secondSummary = await second.runLoop();

    expect(secondSummary.turns).toEqual([
      { turnId: "3", status: "completed", reason: null },
    ]);
    expect(server.requests).toHaveLength(3);
    // A second, distinct engine process — and it picked the conversation up
    // rather than starting one, so the transcript came with it.
    expect(spawned).toHaveLength(2);
    expect(new Set(spawned).size).toBe(2);
    const resumedBody = JSON.stringify(server.requests[2]?.body.messages);
    expect(resumedBody).toContain("first turn");
    expect(resumedBody).toContain("third turn, after the restart");
    expect(
      secondGateway.events.some(
        (event) =>
          event.event === "result" &&
          (event.data as { session_id?: string }).session_id === resume,
      ),
    ).toBe(true);

    // Both engine processes were reaped before their hosts returned.
    expect(exited).toHaveLength(2);

    // Third process: handed turn 1 again, as a retry after a crash would be.
    // The engine already holds its uuid and would swallow it without an
    // answer; the transcript says so before anything is sent.
    const thirdGateway = new FakeWorkerGateway({
      runtimeConfig,
      sessionId: SESSION_ID,
      attemptId: "att_fake_3",
      firstTurn: 1,
    });
    thirdGateway.enqueue("first turn");
    const third = new WorkerHost({
      checkpoints: new RecordingCheckpoints({
        mode: "resume",
        resume,
        localTranscriptResume: true,
      }),
      execution: { bootstrapNonce: "wln_test", generation: 3, id: "exec-1" },
      engines,
      gateway: thirdGateway,
      logger: silent,
      runtimes: registry(),
      timeouts,
      workspace: noWorkspace,
    });
    const began = Date.now();

    const thirdSummary = await third.runLoop();

    expect(thirdSummary.turns).toEqual([
      {
        turnId: "1",
        status: "outcome_unknown",
        reason: "input_already_consumed",
      },
    ]);
    // Nothing reached the model again, and nothing waited on an answer.
    expect(server.requests).toHaveLength(3);
    expect(Date.now() - began).toBeLessThan(timeouts.maxTurnMs);
    expect(thirdSummary.outcome).toBe("drained");
    expect(exited).toHaveLength(3);
  }, 90_000);

  test("a new process continues the conversation on the model its claim names, not the one the conversation began on", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "94s-2983-" });
    const { home, workspace } = isolated;
    server = startFakeAnthropicServer((_request, index) =>
      textReply(`turn-${index + 1}`),
    );
    const endpoint = server.url;
    const spawned: number[] = [];
    const engines = new EngineProcesses();
    const registry = (): RuntimeRegistry =>
      sdkRuntimes(endpoint, home, workspace, {
        onSpawn: (pid, kill) => {
          spawned.push(pid);
          engines.onSpawn(pid, kill);
        },
        onExit: (pid) => engines.onExit(pid),
      });
    const configOn = (model: string): RuntimeConfig => ({
      model,
      tools: [],
      permission_mode: "default",
      provider: {
        kind: "anthropic",
        endpoint,
        auth: { kind: "egress_token", token: crypto.randomUUID() },
      },
    });

    const firstGateway = new FakeWorkerGateway({
      runtimeConfig: configOn(MODEL),
      sessionId: SESSION_ID,
    });
    const firstCheckpoints = new RecordingCheckpoints({ mode: "new" });
    firstGateway.enqueue("first turn");
    firstGateway.enqueue("second turn");
    const firstSummary = await new WorkerHost({
      checkpoints: firstCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      engines,
      gateway: firstGateway,
      logger: silent,
      runtimes: registry(),
      timeouts,
      workspace: noWorkspace,
    }).runLoop();

    expect(firstSummary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "completed", reason: null },
    ]);
    const resume = firstCheckpoints.resumeHandle;
    if (resume === undefined) throw new Error("No engine session was captured");

    // Only the model differs: the agent's new release names another one. Not
    // the engine's own default, which it would also send with no model given.
    const secondGateway = new FakeWorkerGateway({
      runtimeConfig: configOn("claude-haiku-5-5"),
      sessionId: SESSION_ID,
      attemptId: "att_fake_2",
      firstTurn: 3,
    });
    secondGateway.enqueue("third turn, on another model");
    const secondSummary = await new WorkerHost({
      checkpoints: new RecordingCheckpoints({
        mode: "resume",
        resume,
        localTranscriptResume: true,
      }),
      execution: { bootstrapNonce: "wln_test", generation: 2, id: "exec-1" },
      engines,
      gateway: secondGateway,
      logger: silent,
      runtimes: registry(),
      timeouts,
      workspace: noWorkspace,
    }).runLoop();

    expect(secondSummary.turns).toEqual([
      { turnId: "3", status: "completed", reason: null },
    ]);
    expect(spawned).toHaveLength(2);
    expect(server.requests.map((request) => request.body.model)).toEqual([
      MODEL,
      MODEL,
      "claude-haiku-5-5",
    ]);
    // The whole earlier conversation, in order, went to the new model.
    const resumedBody = JSON.stringify(server.requests[2]?.body.messages);
    const said = [
      "first turn",
      "turn-1",
      "second turn",
      "turn-2",
      "third turn, on another model",
    ].map((text) => resumedBody.indexOf(text));
    expect(said.every((at) => at >= 0)).toBe(true);
    expect(said).toEqual([...said].sort((a, b) => a - b));
    expect(
      secondGateway.events.some(
        (event) =>
          event.event === "result" &&
          (event.data as { session_id?: string }).session_id === resume,
      ),
    ).toBe(true);
  }, 90_000);
});

/** Resolves once the SDK gives up the request, or after `ms` regardless. */
function abandonedBy(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

const waitFor = (condition: () => boolean, label: string): Promise<void> =>
  pollFor(condition, label, { timeoutMs: 30_000, stepMs: 20 });

/** Commits a checkpoint whenever the run says one is ready. */
function committing(): WorkerCheckpointPort & { refs: CheckpointRef[] } {
  const refs: CheckpointRef[] = [];
  return {
    refs,
    restorePlan: async () => ({ mode: "new" }),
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
}

// The SDK has no `interrupted` terminal reason: an interrupt ends the turn as
// an abort, and only the host knows it asked for one.
describe("WorkerHost interrupt against the actual Claude SDK", () => {
  const cases: Array<{
    moment: "streaming" | "tool";
    terminalReason: string;
    withCheckpoint: boolean;
  }> = [
    {
      moment: "streaming",
      terminalReason: "aborted_streaming",
      withCheckpoint: true,
    },
    {
      moment: "streaming",
      terminalReason: "aborted_streaming",
      withCheckpoint: false,
    },
    { moment: "tool", terminalReason: "aborted_tools", withCheckpoint: true },
    { moment: "tool", terminalReason: "aborted_tools", withCheckpoint: false },
  ];

  test.each(cases)(
    "an interrupt while $moment ($terminalReason) ends the turn as interrupted, checkpoint captured: $withCheckpoint",
    async ({ moment, terminalReason, withCheckpoint }) => {
      isolated = await createIsolatedWorkspace({ prefix: "94s-287-" });
      const { home, workspace } = isolated;
      server = startFakeAnthropicServer(async (request, index) => {
        if (moment === "tool" && index === 0) {
          return toolReply("Bash", {
            // sed's `w` is on the workspace ask list, so the call waits for
            // a person.
            command: 'echo x | sed -n "w interrupted.txt"',
            description: "Create a file",
          });
        }
        // Held open: only the interrupt ends this response.
        await abandonedBy(request.signal, 30_000);
        return textReply("too late");
      });
      const engines = new EngineProcesses();
      const gateway = new FakeWorkerGateway({
        runtimeConfig: {
          model: MODEL,
          tools: moment === "tool" ? ["Bash"] : [],
          permission_mode: "default",
          provider: {
            kind: "anthropic",
            endpoint: server.url,
            auth: { kind: "egress_token", token: "placeholder-local" },
          },
        },
        sessionId: SESSION_ID,
      });
      const checkpoints = withCheckpoint
        ? committing()
        : new RecordingCheckpoints({ mode: "new" });
      gateway.enqueue("run until interrupted");
      const host = new WorkerHost({
        checkpoints,
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        engines,
        gateway,
        logger: silent,
        runtimes: sdkRuntimes(server.url, home, workspace, engines),
        timeouts,
        workspace: noWorkspace,
      });

      const loop = host.runLoop();
      if (moment === "tool") {
        await waitFor(
          () => gateway.registrations.length === 1,
          "the permission request",
        );
      } else {
        await waitFor(() => server?.requests.length === 1, "the model call");
      }
      gateway.interrupt("1");
      const summary = await loop;

      const finalized = gateway.finalized[0];
      expect(finalized?.terminal.result).toMatchObject({
        terminal_reason: terminalReason,
      });
      if (withCheckpoint) {
        expect(summary.turns).toEqual([
          {
            turnId: "1",
            status: "interrupted",
            reason: "error_during_execution",
          },
        ]);
        expect(finalized?.checkpoint).toEqual(
          (checkpoints as ReturnType<typeof committing>).refs[0] ?? null,
        );
        expect(finalized?.checkpoint).not.toBeNull();
      } else {
        expect(summary.turns).toEqual([
          {
            turnId: "1",
            status: "outcome_unknown",
            reason: "interrupt_checkpoint_unavailable",
          },
        ]);
        expect(finalized?.checkpoint).toBeNull();
        expect(summary.outcome).toBe("drained");
      }
      // The tool never ran: its permission was voided by the interrupt.
      expect(await Bun.file(`${workspace}/interrupted.txt`).exists()).toBe(
        false,
      );
    },
    90_000,
  );
});

// What a stop signal leaves of a turn running a command today: nothing is
// finalized or captured, so once the execution is gone the server fails the
// turn as worker_gone and keeps the session, and a person continues it from
// the last checkpoint (unknown only if a person had asked for that stop).
describe("WorkerHost stop signal against the actual Claude SDK", () => {
  test("a SIGTERM while a shell command runs waits out the drain budget, cuts the command and releases the turn unfinalized", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "94s-2983-" });
    const { home, workspace } = isolated;
    server = startFakeAnthropicServer((_request, index) =>
      index === 0
        ? toolReply(
            "Bash",
            {
              command:
                "echo $$ > loop.pid; while :; do echo tick; sleep 0.2; done",
              description: "Run until stopped",
            },
            "toolu_cut",
          )
        : textReply("after the command"),
    );
    const engines = new EngineProcesses();
    const gateway = new FakeWorkerGateway({
      runtimeConfig: {
        // auto mode's check (the fake's, which allows) lets the loop run.
        model: "claude-sonnet-5",
        tools: ["Bash"],
        permission_mode: "auto",
        provider: {
          kind: "anthropic",
          endpoint: server.url,
          auth: { kind: "egress_token", token: "[REDACTED]" },
        },
      },
      sessionId: SESSION_ID,
    });
    const checkpoints = new RecordingCheckpoints({ mode: "new" });
    const trail: string[] = [];
    gateway.enqueue("run a command that does not end");
    const host = new WorkerHost({
      checkpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      engines,
      gateway,
      logger: {
        info: (event) => trail.push(event),
        warn: (event) => trail.push(event),
        error: (event) => trail.push(event),
      },
      runtimes: sdkRuntimes(server.url, home, workspace, engines),
      timeouts,
      workspace: noWorkspace,
    });

    const loop = host.runLoop();
    const pidPath = `${workspace}/loop.pid`;
    await waitFor(
      () => existsSync(pidPath) && statSync(pidPath).size > 0,
      "the command to start",
    );
    const pid = Number((await Bun.file(pidPath).text()).trim());
    const signalled = Date.now();
    host.drain("received SIGTERM");
    const summary = await loop;

    expect(Date.now() - signalled).toBeGreaterThanOrEqual(
      timeouts.drainTimeoutMs,
    );
    expect(summary).toEqual({
      outcome: "drained",
      reason: "received SIGTERM",
      turns: [],
    });
    expect(gateway.finalized).toEqual([]);
    expect(checkpoints.preparations).toEqual([]);
    expect(gateway.releases).toEqual([
      {
        session_id: SESSION_ID,
        turn_id: null,
        attempt_id: "att_fake",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
        reason: "received SIGTERM",
        stop_kind: "drain",
      },
    ]);
    expect(trail).toEqual([
      "worker.claimed",
      "worker.workspace.prepared",
      "worker.turn.started",
      "worker.turn.input_written",
      "worker.turn.engine_answered",
      "worker.stopping",
      // Asked to stop before the next tool; the command never gets there.
      "worker.boundary_stop.asked",
      "worker.engine.exited",
      "worker.released",
      "worker.stopped",
    ]);
    // The model was not asked again after the command was cut.
    expect(server.requests).toHaveLength(1);
    expect(() => process.kill(pid, 0)).toThrow();

    // What the session's stream holds of the cut call.
    const fromCall = gateway.events.slice(
      gateway.events.findIndex((event) => event.event === "tool_use"),
    );
    const kinds = fromCall.map(
      (event) =>
        `${event.event}:${(event.data as { subtype?: string }).subtype ?? ""}`,
    );
    expect(kinds[0]).toBe("tool_use:");
    expect(kinds.at(-1)).toBe("result:error_during_execution");
    // The task's notification and the call's result come in either order.
    expect(kinds.slice(1, -1).sort()).toEqual([
      "system:task_notification",
      "system:task_started",
      "tool_result:",
    ]);
    expect(
      fromCall.find((event) => event.event === "tool_result")?.data,
    ).toEqual({
      type: "tool_result",
      content:
        "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed. Correction to the text above: this call was stopped while running, not refused before it ran. It may have run in part or in full, and its changes may have been written. No permission prompt was involved. Work it started elsewhere (a remote command, a background process) may still be running, so check before starting the same work again. The instruction to stop and wait still stands.",
      is_error: true,
      tool_use_id: "toolu_cut",
    });
    expect(fromCall.at(-1)?.data).toMatchObject({
      type: "result",
      subtype: "error_during_execution",
      terminal_reason: "aborted_tools",
      is_error: true,
    });
  }, 90_000);
});

describe("WorkerHost resuming after the repository's instructions changed, against the actual Claude SDK", () => {
  const NOTICE =
    "of the repository you are working in changed. This version replaces the one you were given before:";
  const ALPHA = "End every answer with the word ALPHA.";
  const BRAVO = "End every answer with the word BRAVO.";

  /**
   * One turn in a process whose workspace's instructions say ALPHA, then two
   * in a new process resuming that engine session with `second`; the messages
   * of the request each of those two sent.
   */
  async function resumedWith(
    second: Pick<
      Extract<RuntimeResumePlan, { mode: "resume" }>,
      "committedInstructions" | "instructionsChanged"
    >,
  ) {
    isolated = await createIsolatedWorkspace({ prefix: "94s-2983-a6-" });
    const { home, workspace } = isolated;
    server = startFakeAnthropicServer((_request, index) =>
      textReply(`turn-${index + 1}`),
    );
    const endpoint = server.url;
    const engines = new EngineProcesses();
    const registry = (): RuntimeRegistry =>
      sdkRuntimes(endpoint, home, workspace, {
        onSpawn: (pid, kill) => engines.onSpawn(pid, kill),
        onExit: (pid) => engines.onExit(pid),
      });
    const runtimeConfig: RuntimeConfig = {
      model: MODEL,
      tools: [],
      permission_mode: "default",
      project_settings: { repository_instructions: true },
      provider: {
        kind: "anthropic",
        endpoint,
        auth: { kind: "egress_token", token: crypto.randomUUID() },
      },
    };

    const firstGateway = new FakeWorkerGateway({
      runtimeConfig,
      sessionId: SESSION_ID,
    });
    const firstCheckpoints = new RecordingCheckpoints({ mode: "new" });
    firstGateway.enqueue("first turn");
    await new WorkerHost({
      checkpoints: firstCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      engines,
      gateway: firstGateway,
      logger: silent,
      runtimes: registry(),
      timeouts,
      workspace: { ...noWorkspace, committedInstructions: () => `${ALPHA}\n` },
    }).runLoop();
    const resume = firstCheckpoints.resumeHandle;
    if (resume === undefined) throw new Error("No engine session was captured");

    const secondGateway = new FakeWorkerGateway({
      runtimeConfig,
      sessionId: SESSION_ID,
      attemptId: "att_fake_2",
      firstTurn: 2,
    });
    secondGateway.enqueue("second turn, in a new process");
    secondGateway.enqueue("third turn, in the same process");
    const secondSummary = await new WorkerHost({
      checkpoints: new RecordingCheckpoints({
        mode: "resume",
        resume,
        localTranscriptResume: true,
        ...second,
      }),
      execution: { bootstrapNonce: "wln_test", generation: 2, id: "exec-1" },
      engines,
      gateway: secondGateway,
      logger: silent,
      runtimes: registry(),
      timeouts,
      workspace: noWorkspace,
    }).runLoop();

    expect(secondSummary.turns).toEqual([
      { turnId: "2", status: "completed", reason: null },
      { turnId: "3", status: "completed", reason: null },
    ]);
    expect(server.requests).toHaveLength(3);
    const [, first, next] = server.requests.map(({ body }) =>
      JSON.stringify(body.messages),
    );
    if (first === undefined || next === undefined) {
      throw new Error("The resumed process sent too little");
    }
    return { first, next };
  }

  test("the first request of a resume whose instructions changed carries the new ones ahead of the input, once", async () => {
    const { first, next } = await resumedWith({
      committedInstructions: () => `${BRAVO}\n`,
      instructionsChanged: true,
    });

    expect(first.split(NOTICE)).toHaveLength(2);
    const notice = first.indexOf(NOTICE);
    expect(notice).toBeLessThan(first.indexOf(BRAVO));
    expect(first.indexOf(BRAVO)).toBeLessThan(
      first.indexOf("second turn, in a new process"),
    );
    // After the first turn of the conversation: the history stays as it was.
    expect(first.indexOf("first turn")).toBeLessThan(notice);
    // The next input goes alone: the notice is there once, as history.
    expect(next.split(NOTICE)).toHaveLength(2);
    expect(next.indexOf(NOTICE)).toBeLessThan(
      next.indexOf("second turn, in a new process"),
    );
    expect(next.indexOf("second turn, in a new process")).toBeLessThan(
      next.indexOf("third turn, in the same process"),
    );
  }, 90_000);

  test("the first request of a resume whose instructions did not change carries no notice", async () => {
    const { first, next } = await resumedWith({
      committedInstructions: () => `${ALPHA}\n`,
    });

    expect(first).toContain("second turn, in a new process");
    expect(next).toContain("third turn, in the same process");
    for (const sent of [first, next]) {
      expect(sent).not.toContain(NOTICE);
      expect(sent).not.toContain(BRAVO);
    }
  }, 90_000);
});
