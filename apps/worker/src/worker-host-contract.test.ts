import { describe, expect, test } from "bun:test";
import {
  type AllowRulesRequest,
  type AttachedEnvironmentRequest,
  type ClaimEngineTelemetry,
  type McpConfirmRequest,
  type PermissionGrant,
  type PrivateRepositoriesRequest,
  REPOSITORY_PINS_MAX,
  type RuntimeConfig,
  type SessionEvent,
  sessionEventSchema,
} from "@werft-ai/contracts";
import {
  type AgentInput,
  approvalInputHash,
  type RuntimeEvent,
  type TurnEnded,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { WorkerTimeouts } from "./config.ts";
import { createConsoleLogger } from "./console-logger.ts";
import { CredentialRelay } from "./credential-relay.ts";
import { EngineTelemetryRelay } from "./telemetry/engine-relay.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { waitFor } from "./testing/wait-for.ts";
import { WorkerHost, type WorkerLogger } from "./worker-host.ts";
import type { RuntimeLaunch } from "./worker-host-types.ts";

// The host driven by a run that implements the contract directly, with no
// Claude driver underneath, so nothing here leans on how the Claude adapter
// shapes a request.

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

function publicEvent(
  id: string,
  event: string,
  data: unknown,
  inputs?: readonly string[],
): RuntimeEvent {
  return {
    type: "public",
    event: sessionEventSchema.parse({ id, event, data }) as SessionEvent,
    ...(inputs === undefined ? {} : { inputs }),
  };
}

function turnEnded(input: AgentInput, turn: Partial<TurnEnded> = {}) {
  return {
    type: "turn.ended",
    turn: {
      isError: false,
      abortedByStop: false,
      budgetExceeded: false,
      engineResult: { outcome: "done" },
      cost: { countRestarted: false, unknown: true },
      inputs: [input.uuid],
      ...turn,
    },
  } satisfies RuntimeEvent;
}

/** Ends the turn `input` started. */
function finish(
  run: ScriptedRun,
  input: AgentInput,
  turn: Partial<TurnEnded> = {},
): void {
  run.push(
    publicEvent("done", "system", { type: "system", subtype: "done" }, [
      input.uuid,
    ]),
    turnEnded(input, turn),
  );
}

function host(
  run: ScriptedRun,
  logger?: WorkerLogger,
  overrides: Partial<WorkerTimeouts> = {},
  sleep?: (ms: number) => Promise<void>,
) {
  const gateway = new FakeWorkerGateway();
  const worker = new WorkerHost({
    ...(sleep === undefined ? {} : { sleep }),
    checkpoints: unwiredCheckpoints,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: logger ?? { info: () => {}, warn: () => {}, error: () => {} },
    runtimes: { launcherFor: () => ({ start: () => run }) },
    timeouts: { ...timeouts, ...overrides },
    workspace: noWorkspace,
  });
  return { gateway, worker };
}

test("worker shutdown closes the credential relay listener", async () => {
  const relay = new CredentialRelay("http://127.0.0.1:1");
  const origin = relay.originFor("fixture");
  const run = new ScriptedRun();
  run.onSend = (sent) => finish(run, sent);
  const gateway = new FakeWorkerGateway();
  gateway.enqueue("hello");
  const worker = new WorkerHost({
    checkpoints: unwiredCheckpoints,
    closeCredentialRelay: relay.stop,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    runtimes: { launcherFor: () => ({ start: () => run }) },
    timeouts,
    workspace: noWorkspace,
  });
  try {
    await worker.runLoop();
    await expect(fetch(`${origin}/repository`)).rejects.toThrow();
  } finally {
    relay.stop();
  }
});

test("[보안] the engine is told where to write its own data and never whose it is, and is heard as it ends", async () => {
  const sent: { authorization: string | null }[] = [];
  const relay = new EngineTelemetryRelay({
    fetch: async (_, init) => {
      sent.push(Object.fromEntries(new Headers(init.headers)) as never);
      return new Response();
    },
  });
  const work = async (engine_telemetry?: ClaimEngineTelemetry) => {
    let launched: RuntimeLaunch | undefined;
    const run = new ScriptedRun();
    run.onSend = (input) => finish(run, input);
    const gateway = new FakeWorkerGateway();
    const claim = gateway.bootstrapClaim.bind(gateway);
    let credential = "";
    gateway.bootstrapClaim = async (request) => {
      const claimed = await claim(request);
      credential = claimed.session_credential;
      return { ...claimed, ...(engine_telemetry && { engine_telemetry }) };
    };
    gateway.enqueue("hello");
    const close = run.close.bind(run);
    run.close = async () => {
      const endpoint = launched?.telemetry?.endpoint;
      if (endpoint)
        await fetch(`${endpoint}/v1/logs`, { method: "POST", body: "{}" });
      await close();
    };
    await new WorkerHost({
      checkpoints: unwiredCheckpoints,
      engineTelemetry: relay,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      runtimes: {
        launcherFor: () => ({
          start: (launch) => {
            launched = launch;
            return run;
          },
        }),
      },
      timeouts,
      workspace: noWorkspace,
    }).runLoop();
    return { launched, credential };
  };
  expect((await work()).launched).not.toHaveProperty("telemetry");
  const { launched, credential } = await work({
    ingest_url: "http://api.internal:4319",
    signals: ["logs"],
    include_content: false,
    metrics: null,
  });
  expect(launched?.telemetry).toMatchObject({
    signals: ["logs"],
    includeContent: false,
  });
  expect(JSON.stringify(launched)).not.toContain(credential);
  expect(sent).toMatchObject([{ authorization: `Bearer ${credential}` }]);
  relay.stop();
});

test("every line after a claim names its session, attempt and workspace, and the next session's names none of the one before", async () => {
  const lines: Record<string, unknown>[] = [];
  const logger = createConsoleLogger({
    level: "info",
    write: (line) => lines.push(JSON.parse(line)),
  });
  const work = async (workspaceId: string | undefined) => {
    const ids = {
      session_id: crypto.randomUUID(),
      attempt_id: `att_${crypto.randomUUID()}`,
      workspace_id: workspaceId,
    };
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    const gateway = new FakeWorkerGateway({
      sessionId: ids.session_id,
      attemptId: ids.attempt_id,
    });
    const claim = gateway.bootstrapClaim.bind(gateway);
    gateway.bootstrapClaim = async (request) => {
      // As another part of the process would write while it waits.
      logger.info("probe.unclaimed");
      return { ...(await claim(request)), workspace_id: workspaceId };
    };
    gateway.enqueue("hello");
    const worker = new WorkerHost({
      checkpoints: unwiredCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      logger,
      runtimes: { launcherFor: () => ({ start: () => run }) },
      timeouts,
      workspace: noWorkspace,
    });
    const from = lines.length;
    await worker.runLoop();
    logger.warn("probe.observer");
    return { ids, written: lines.slice(from) };
  };
  const named = ({
    session_id,
    attempt_id,
    workspace_id,
  }: (typeof lines)[0]) => ({
    session_id,
    attempt_id,
    workspace_id,
  });
  const none = {
    session_id: undefined,
    attempt_id: undefined,
    workspace_id: undefined,
  };

  // The second as an API from before the field answers: no workspace.
  for (const workspaceId of [crypto.randomUUID(), undefined]) {
    const { ids, written } = await work(workspaceId);
    const events = written.map(({ event }) => event);
    expect(events[0]).toBe("probe.unclaimed");
    expect(events).toContain("worker.turn.started");
    expect(events.at(-1)).toBe("probe.observer");
    expect(named(written[0] ?? {})).toEqual(none);
    for (const line of written.slice(1)) expect(named(line)).toEqual(ids);
  }
});

describe("the log of how far a turn's input got", () => {
  const STAGES = [
    "worker.turn.started",
    "worker.turn.input_written",
    "worker.turn.engine_answered",
  ];

  /** One turn's stages as logged, and the whole log as text. */
  async function logged(
    run: ScriptedRun,
    how: { restored?: true; until?: string } = {},
  ) {
    const lines: Record<string, unknown>[] = [];
    const ids = {
      session_id: crypto.randomUUID(),
      attempt_id: `att_${crypto.randomUUID()}`,
    };
    const gateway = new FakeWorkerGateway({
      sessionId: ids.session_id,
      attemptId: ids.attempt_id,
    });
    gateway.enqueue("MARKED INPUT");
    const worker = new WorkerHost({
      checkpoints: how.restored
        ? {
            ...unwiredCheckpoints,
            restorePlan: async () => ({ mode: "resume", resume: "s-1" }),
          }
        : unwiredCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      logger: createConsoleLogger({
        level: "info",
        write: (line) => lines.push(JSON.parse(line)),
      }),
      runtimes: { launcherFor: () => ({ start: () => run }) },
      timeouts,
      workspace: noWorkspace,
    });
    const loop = worker.runLoop();
    const named = () =>
      lines.filter(({ event }) => STAGES.includes(event as string));
    const { until } = how;
    let stuckAt: ReturnType<typeof named> | undefined;
    if (until !== undefined) {
      await waitFor(() => lines.some(({ event }) => event === until), until);
      await Bun.sleep(20);
      stuckAt = named();
      const [input] = run.inputs;
      if (input !== undefined) finish(run, input);
    }
    await loop;
    const stages = stuckAt ?? named();
    for (const stage of stages) {
      expect(stage).toMatchObject({ ...ids, turn_id: "1" });
      expect(Date.parse(stage.timestamp as string)).toBeGreaterThan(0);
    }
    return {
      stages: stages.map(({ event }) => event),
      text: JSON.stringify(lines),
    };
  }

  test.each([{}, { restored: true }] as const)(
    "names when the input was written and when the engine first answered, once each, and none of their words (%p)",
    async (how) => {
      const run = new ScriptedRun();
      run.onSend = (input) => {
        run.push(
          publicEvent("init", "system", { type: "system", subtype: "init" }, [
            input.uuid,
          ]),
          ...["one", "two"].map((id) =>
            publicEvent(
              id,
              "assistant",
              { type: "assistant", message: { content: "MARKED ANSWER" } },
              [input.uuid],
            ),
          ),
        );
        finish(run, input);
      };
      const { stages, text } = await logged(run, how);
      expect(stages).toEqual(STAGES);
      expect(text).not.toContain("MARKED");
    },
  );

  test("stops at the start for an engine that takes no input, and at the input for one that says nothing back", async () => {
    const deaf = new ScriptedRun();
    deaf.written = new Promise(() => {});
    const mute = new ScriptedRun();
    mute.onSend = (input) =>
      mute.push(
        publicEvent("init", "system", { type: "system", subtype: "init" }, [
          input.uuid,
        ]),
      );
    const reached = [];
    for (const [run, until] of [
      [deaf, "worker.turn.started"],
      [mute, "worker.turn.input_written"],
    ] as const) {
      reached.push((await logged(run, { until })).stages);
    }
    expect(reached).toEqual([STAGES.slice(0, 1), STAGES.slice(0, 2)]);
  });
});

/** A tool call in the run's own words: no Claude message shape anywhere. */
function call(
  run: ScriptedRun,
  sent: AgentInput,
  id: string,
  rememberOffer?: { toolName: string; ruleContent?: string }[],
  confirm?: McpConfirmRequest,
): void {
  const input = { command: `run ${id}` };
  run.push(
    publicEvent(
      id,
      "system",
      { type: "system", subtype: "tool_call", call: id },
      [sent.uuid],
    ),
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
        ...(rememberOffer === undefined ? {} : { rememberOffer }),
        ...(confirm === undefined ? {} : { confirm }),
      },
    },
  );
}

const RUN_RULE = [{ toolName: "shell", ruleContent: "run:*" }];

describe("WorkerHost over a run that implements the contract itself", () => {
  test("puts a request the run calls a question to the person as one, whatever its tool is named", async () => {
    const run = new ScriptedRun();
    // Nothing like AskUserQuestion: the questions and their ids are the run's.
    const input = { topic: "deploy target" };
    const questions = [
      {
        question_id: "target",
        prompt: "Which environment?",
        options: [
          { option_id: "target-staging", label: "staging" },
          { option_id: "target-production", label: "production" },
        ],
        multi_select: false,
        allow_free_text: false,
      },
    ];
    run.onSend = (sent) => {
      const block = { type: "tool_use", id: "call_1", name: "ask_human" };
      const message = { role: "assistant", content: [block] };
      run.push(
        publicEvent(
          "call_1",
          "tool_use",
          { type: "assistant", message, parent_tool_use_id: null },
          [sent.uuid],
        ),
        { type: "tool.called", toolCallId: "call_1", tool: "ask_human" },
        {
          type: "approval.requested",
          request: {
            localId: "local-1",
            toolCallId: "call_1",
            tool: { name: "ask_human", input },
            inputHash: approvalInputHash("ask_human", input),
            askedAt: performance.now(),
            kind: "question",
            questions,
          },
        },
      );
      run.onAnswer = () => finish(run, sent);
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("pick one");
    const loop = worker.runLoop();
    for (let waited = 0; gateway.registered().length === 0; waited += 5) {
      if (waited > 2_000) throw new Error("nothing was registered");
      await Bun.sleep(5);
    }
    const [registration] = gateway.registered();
    expect(registration?.request).toEqual({ kind: "question", questions });
    gateway.answer({
      request_id: registration?.request_id ?? "",
      kind: "question",
      answers: [
        { question_id: "target", selected_option_ids: ["target-production"] },
      ],
    });

    const summary = await loop;

    expect(run.answers).toEqual([
      {
        localId: "local-1",
        inputHash: approvalInputHash("ask_human", input),
        kind: "answered",
        answers: [
          { question_id: "target", selected_option_ids: ["target-production"] },
        ],
      },
    ]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
  });

  test("hands the registry the earlier builds the claim names, and none without them", async () => {
    // The claim as the worker got it: the registry reads the field itself.
    for (const restorable of [
      [{ sdk_version: "0.3.270", cli_version: "2.1.270" }],
      undefined,
    ]) {
      const run = new ScriptedRun();
      run.onSend = (sent) => finish(run, sent);
      const gateway = new FakeWorkerGateway();
      const claim = gateway.bootstrapClaim.bind(gateway);
      gateway.bootstrapClaim = async (request) => ({
        ...(await claim(request)),
        ...(restorable === undefined
          ? {}
          : { restorable_runtimes: restorable }),
      });
      const handed: unknown[] = [];
      const worker = new WorkerHost({
        checkpoints: unwiredCheckpoints,
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        gateway,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        runtimes: {
          launcherFor: (_runtime, claim) => {
            handed.push(claim?.restorable_runtimes);
            return { start: () => run };
          },
        },
        timeouts,
        workspace: noWorkspace,
      });
      gateway.enqueue("hello");
      await worker.runLoop();
      expect(handed).toEqual([restorable]);
    }
  });

  test("hands the claim's git trailers on before the run starts; a failed write is only logged", async () => {
    const git = {
      co_author: {
        name: "octocat",
        email: "583231+octocat@users.noreply.github.com",
      },
      session_url: "https://console.example.com/sessions/s-1",
    };
    for (const fails of [false, true]) {
      const run = new ScriptedRun();
      run.onSend = (sent) => finish(run, sent);
      const gateway = new FakeWorkerGateway();
      const claim = gateway.bootstrapClaim.bind(gateway);
      gateway.bootstrapClaim = async (request) => ({
        ...(await claim(request)),
        git,
      });
      const handed: unknown[] = [];
      const warnings: string[] = [];
      const worker = new WorkerHost({
        checkpoints: unwiredCheckpoints,
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        gateway,
        gitTrailers: async (given) => {
          handed.push(given.git);
          if (fails) throw new Error("read-only home");
        },
        logger: {
          info: () => {},
          warn: (event) => warnings.push(event),
          error: () => {},
        },
        runtimes: {
          launcherFor: () => ({
            start: () => {
              handed.push("started");
              return run;
            },
          }),
        },
        timeouts,
        workspace: noWorkspace,
      });
      gateway.enqueue("hello");
      const summary = await worker.runLoop();
      expect(handed).toEqual([git, "started"]);
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      expect(warnings.includes("worker.git_trailers.not_written")).toBe(fails);
    }
  });

  describe("a turn's requester (94S-1304)", () => {
    const octocat = {
      name: "octocat",
      email: "583231+octocat@users.noreply.github.com",
    };
    const git = { co_author: null, session_url: "https://c/s/1" };

    async function runTurns(
      inputs: { coAuthor?: typeof octocat | null }[],
      writes: (given: unknown, calls: number) => Promise<void>,
    ) {
      const run = new ScriptedRun();
      run.onSend = (sent) => finish(run, sent);
      const gateway = new FakeWorkerGateway();
      const claim = gateway.bootstrapClaim.bind(gateway);
      gateway.bootstrapClaim = async (request) => ({
        ...(await claim(request)),
        git,
      });
      const handed: unknown[] = [];
      const warnings: string[] = [];
      const worker = new WorkerHost({
        checkpoints: unwiredCheckpoints,
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        gateway,
        gitTrailers: async (given) => {
          handed.push(given.git?.co_author);
          await writes(given.git?.co_author, handed.length);
        },
        logger: {
          info: () => {},
          warn: (event) => warnings.push(event),
          error: () => {},
        },
        runtimes: { launcherFor: () => ({ start: () => run }) },
        timeouts,
        workspace: noWorkspace,
      });
      for (const input of inputs) gateway.enqueue("go", input);
      const summary = await worker.runLoop();
      return { handed, warnings, summary };
    }

    test("the files change at each turn's start, so one claim's turns name their own requesters", async () => {
      const { handed, summary } = await runTurns(
        [{ coAuthor: null }, { coAuthor: octocat }, { coAuthor: null }],
        async () => {},
      );
      expect(handed).toEqual([null, null, octocat, null]);
      expect(summary.turns.map((turn) => turn.status)).toEqual([
        "completed",
        "completed",
        "completed",
      ]);
    });

    test("an old control host sends no field: the claim's files stand", async () => {
      const { handed } = await runTurns([{}, {}], async () => {});
      expect(handed).toEqual([null]);
    });

    test("an input without the field after one that had it goes back to the claim's value", async () => {
      const { handed } = await runTurns(
        [{ coAuthor: octocat }, {}],
        async () => {},
      );
      expect(handed).toEqual([null, octocat, null]);
    });

    test("a turn whose files cannot be written is not started", async () => {
      const { handed, warnings, summary } = await runTurns(
        [{ coAuthor: octocat }],
        async (_given, calls) => {
          if (calls > 1) throw new Error("read-only home");
        },
      );
      expect(handed[1]).toEqual(octocat);
      expect(warnings).toContain("worker.git_trailers.turn_not_started");
      expect(summary.turns).toEqual([]);
      // The attempt stops instead of being handed the same input again.
      expect(summary.outcome).toBe("failed");
      expect(handed).toHaveLength(2);
    });
  });

  test("starts the engine with the git settings made from its claim", async () => {
    const git_author = {
      name: "werft-dev[bot]",
      email: "41898282+werft-dev[bot]@users.noreply.github.com",
    };
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    const gateway = new FakeWorkerGateway();
    const claim = gateway.bootstrapClaim.bind(gateway);
    gateway.bootstrapClaim = async (request) => ({
      ...(await claim(request)),
      git_author,
    });
    const launches: unknown[] = [];
    const worker = new WorkerHost({
      checkpoints: unwiredCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      gitEnvironment: (given) => ({
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "user.name",
        GIT_CONFIG_VALUE_0: given.git_author?.name ?? "none",
      }),
      runtimes: {
        launcherFor: () => ({
          start: (launch) => {
            launches.push(launch.gitEnvironment);
            return run;
          },
        }),
      },
      timeouts,
      workspace: noWorkspace,
    });
    gateway.enqueue("hello");
    await worker.runLoop();
    expect(launches).toEqual([
      {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "user.name",
        GIT_CONFIG_VALUE_0: "werft-dev[bot]",
      },
    ]);
  });

  test.each([true, false, undefined])(
    "the engine asks for an attached repository's values, the private repositories (every one: %p) and the owners' allow rules under the turn it runs",
    async (every) => {
      const run = new ScriptedRun();
      const gateway = new FakeWorkerGateway();
      const asked: unknown[] = [];
      let launched: RuntimeLaunch | undefined;
      let answer: unknown;
      run.onSend = async (sent) => {
        answer = [
          await launched?.repositoryEnvironments?.(),
          await launched?.privateRepositories?.(),
          await launched?.allowRules?.(),
        ];
        finish(run, sent);
      };
      const worker = new WorkerHost({
        checkpoints: unwiredCheckpoints,
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        gateway: Object.assign(gateway, {
          attachedEnvironment: async (request: AttachedEnvironmentRequest) => {
            asked.push(request);
            return {
              repositories: [{ repository_id: "api", env: { STAGE: "test" } }],
            };
          },
          privateRepositories: async (request: PrivateRepositoriesRequest) => {
            asked.push(request);
            return { repositories: ["github.com/acme/api"], every };
          },
          allowRules: async (request: AllowRulesRequest) => {
            asked.push(request);
            return { rules: [" Deploys to staging are allowed. "] };
          },
        }),
        runtimes: {
          launcherFor: () => ({
            start: (launch) => {
              launched = launch;
              return run;
            },
          }),
        },
        timeouts,
        workspace: noWorkspace,
      });
      const turnId = gateway.enqueue("hello");
      await worker.runLoop();
      expect(answer).toEqual([
        [{ repositoryId: "api", values: { STAGE: "test" } }],
        // A control host from before `every` says nothing of it.
        { names: ["github.com/acme/api"], every: every === true },
        [" Deploys to staging are allowed. "],
      ]);
      const underTurn = expect.objectContaining({ turn_id: turnId });
      expect(asked).toEqual([
        underTurn,
        expect.objectContaining({ turn_id: turnId, every: true }),
        underTurn,
      ]);
    },
  );

  test("the owners' allow rules and the private repositories that had no room are a line of the log each, which has their number and none of their words", async () => {
    const run = new ScriptedRun();
    const gateway = new FakeWorkerGateway();
    const rules = ["Deploys to staging are allowed.", "Previews may go."];
    const repositories = ["github.com/acme/api"];
    const lines: string[] = [];
    let launched: RuntimeLaunch | undefined;
    run.onSend = async (sent) => {
      await launched?.allowRules?.();
      launched?.allowRulesLeftOut?.(2);
      // They have room again.
      launched?.allowRulesLeftOut?.(0);
      await launched?.privateRepositories?.();
      launched?.privateRepositoriesLeftOut?.(3);
      finish(run, sent);
    };
    const worker = new WorkerHost({
      checkpoints: unwiredCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway: Object.assign(gateway, {
        allowRules: async () => ({ rules }),
        privateRepositories: async () => ({ repositories }),
      }),
      logger: createConsoleLogger({
        format: "json",
        write: (line) => lines.push(line),
      }),
      runtimes: {
        launcherFor: () => ({
          start: (launch) => {
            launched = launch;
            return run;
          },
        }),
      },
      timeouts,
      workspace: noWorkspace,
    });
    gateway.enqueue("hello");
    await worker.runLoop();
    const told = lines.filter((line) => line.includes("left_out"));
    expect(told.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        level: "warn",
        event: "worker.allow_rules.left_out",
        fields: { left_out: 2, reason: "no_room" },
      }),
      expect.objectContaining({
        level: "warn",
        event: "worker.private_repositories.left_out",
        fields: { left_out: 3, reason: "no_room" },
      }),
    ]);
    for (const words of [...rules, ...repositories]) {
      expect(lines.join()).not.toContain(words);
    }
  });

  test("hands the engine routes to the claim's repositories and their Go modules before the run starts; a failed or empty route write is only logged and names no Go module", async () => {
    const access = { kind: "egress_token" as const, token: "wek_routes" };
    const workspace = {
      repository: {
        id: "app",
        url: "https://github.com/o/app.git",
        branch: "main",
        access,
      },
      additional_repositories: [
        {
          id: "docs",
          url: "https://github.com/o/docs",
          branch: "main",
          access,
        },
      ],
    };
    for (const outcome of ["written", "none", "fails"] as const) {
      const run = new ScriptedRun();
      run.onSend = (sent) => finish(run, sent);
      const gateway = new FakeWorkerGateway();
      const claim = gateway.bootstrapClaim.bind(gateway);
      gateway.bootstrapClaim = async (request) => ({
        ...(await claim(request)),
        workspace,
        session_environment: [
          { name: "STAGE", value: "test", source: "api_connection" },
          {
            name: "NODE_AUTH_TOKEN",
            value: "stand-in",
            source: outcome === "none" ? "repository_file" : "api_connection",
          },
          // The platform's own value stands over any that comes in.
          { name: "GRADLE_USER_HOME", value: "/w", source: "api_connection" },
        ],
      });
      const handed: unknown[] = [];
      const warnings: string[] = [];
      const worker = new WorkerHost({
        checkpoints: unwiredCheckpoints,
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        gateway,
        packageManagers: async (_token, modules, githubNpm) => {
          handed.push([modules, githubNpm]);
          return { GRADLE_USER_HOME: "/home/worker/.gradle" };
        },
        repositoryRoutes: async (given) => {
          handed.push(given);
          if (outcome === "fails") throw new Error("read-only home");
          return outcome === "written";
        },
        logger: {
          info: () => {},
          warn: (event) => warnings.push(event),
          error: () => {},
        },
        runtimes: {
          launcherFor: () => ({
            start: ({ sessionEnvironment }) => {
              handed.push(sessionEnvironment);
              return run;
            },
          }),
        },
        timeouts,
        workspace: noWorkspace,
      });
      gateway.enqueue("hello");
      const summary = await worker.runLoop();
      // Without the routes, GOPRIVATE would send Go straight to github.com.
      expect(handed).toEqual([
        workspace,
        [
          outcome === "written"
            ? ["github.com/o/app", "github.com/o/docs"]
            : [],
          // Only a secret's stand-in, not a repository's own value.
          outcome !== "none",
        ],
        {
          STAGE: "test",
          GRADLE_USER_HOME: "/home/worker/.gradle",
          ...(outcome === "none" ? {} : { NODE_AUTH_TOKEN: "stand-in" }),
        },
      ]);
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      expect(warnings.includes("worker.repository_routes.not_written")).toBe(
        outcome === "fails",
      );
    }
  });

  test("fetches a repository attached mid-turn with the claim's repository token, routes it for git and Go, and reports the commit", async () => {
    const access = { kind: "egress_token" as const, token: "repo-token" };
    const commit = "f".repeat(40);
    const gateway = new FakeWorkerGateway();
    const claim = gateway.bootstrapClaim.bind(gateway);
    gateway.bootstrapClaim = async (request) => ({
      ...(await claim(request)),
      workspace: { repository: null },
      repository_access: access,
    });
    const entry = {
      id: "docs",
      url: "https://github.com/acme/docs.git",
      branch: "main",
    };
    const order = { ...entry, receipt_id: "r-1" };
    const run = new ScriptedRun();
    run.onSend = (sent) => {
      // The agent's call lands mid-turn; the turn ends once it is reported.
      gateway.attachOrders = [order];
      void (async () => {
        while (gateway.attachReports.length === 0) await Bun.sleep(1);
        finish(run, sent);
      })();
    };
    const fetched: unknown[] = [];
    const routed: unknown[] = [];
    const modules: unknown[] = [];
    const prepared: string[] = [];
    const worker = new WorkerHost({
      checkpoints: unwiredCheckpoints,
      prepared: {
        start: (id) => void prepared.push(`start ${id}`),
        attached: (id) => void prepared.push(`attached ${id}`),
      },
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      packageManagers: async (_token, given) => {
        modules.push(given);
        return {};
      },
      repositoryRoutes: async (given) => {
        routed.push(structuredClone(given));
        return true;
      },
      runtimes: { launcherFor: () => ({ start: () => run }) },
      timeouts,
      workspace: {
        ...noWorkspace,
        attachRepository: async (repository) => {
          fetched.push(repository);
          return commit;
        },
      },
    });
    gateway.enqueue("hello");
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
    expect(fetched).toEqual([{ ...entry, access }]);
    expect(gateway.attachReports).toEqual([
      { repository_id: "docs", receipt_id: "r-1", status: "attached", commit },
    ]);
    // Written again with the attached repository, once at the claim before.
    expect(routed).toEqual([
      { repository: null },
      {
        repository: null,
        additional_repositories: [{ ...entry, access, commit }],
      },
    ]);
    expect(modules).toEqual([[], ["github.com/acme/docs"]]);
    expect(prepared).toEqual(["attached docs"]);
  });

  test("the next claim's attached repository is added again once the workspace is restored, before the engine starts", async () => {
    const access = { kind: "egress_token" as const, token: "[REDACTED]" };
    const docs = {
      id: "docs",
      url: "https://github.com/acme/docs.git",
      branch: "main",
      access,
    };
    const gateway = new FakeWorkerGateway();
    const claim = gateway.bootstrapClaim.bind(gateway);
    gateway.bootstrapClaim = async (request) => ({
      ...(await claim(request)),
      workspace: { repository: null, additional_repositories: [docs] },
      repository_access: access,
    });
    const steps: unknown[] = [];
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    const worker = new WorkerHost({
      checkpoints: {
        ...unwiredCheckpoints,
        // The checkout is rebuilt here, with origin alone.
        restorePlan: async () => {
          steps.push("restoring");
          await Bun.sleep(20);
          steps.push("restored");
          return { mode: "new" };
        },
      },
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      runtimes: {
        launcherFor: () => ({
          start: () => {
            steps.push("started");
            return run;
          },
        }),
      },
      timeouts,
      workspace: {
        ...noWorkspace,
        prepare: async () => "restore",
        attachRepositories: async ({ descriptor }) => {
          steps.push(descriptor.additional_repositories);
          return { attached: ["docs"], failed: [], commits: new Map() };
        },
      },
    });
    gateway.enqueue("hello");
    await worker.runLoop();

    expect(steps).toEqual(["restoring", "restored", [docs], "started"]);
  });

  describe("pins the claim's unpinned repositories before the engine starts", () => {
    const docs = {
      id: "docs",
      url: "https://github.com/acme/docs.git",
      branch: "main",
    };
    const wiki = {
      id: "wiki",
      url: "https://github.com/acme/wiki.git",
      branch: "main",
      commit: "a".repeat(40),
    };
    const fetchedAt = "b".repeat(40);

    function pinning(
      answer: (pins: unknown) => Promise<{
        pins: Array<{ repository_id: string; commit: string }>;
      }>,
      // An attach order that an earlier attempt never settled, handed out by
      // a heartbeat before this claim's pins are kept.
      early: false | "docs" | "wiki" = false,
      // More unpinned repositories fetched besides docs, named r0, r1, …
      extra = 0,
      // What the claim's fetch could not take.
      failed: string[] = [],
      // What the restore put in place itself.
      placed?: string[],
    ) {
      const more = Array.from({ length: extra }, (_, index) => ({
        ...docs,
        id: `r${index}`,
      }));
      const gateway = new FakeWorkerGateway();
      if (early !== false) {
        // As the gateway hands it out: with the session's pin, if any.
        gateway.attachOrders = [
          { ...(early === "docs" ? docs : wiki), receipt_id: "r-1" },
        ];
      }
      const claim = gateway.bootstrapClaim.bind(gateway);
      gateway.bootstrapClaim = async (request) => ({
        ...(await claim(request)),
        workspace: {
          repository: null,
          additional_repositories: [{ ...docs }, { ...wiki }, ...more],
        },
      });
      const steps: unknown[] = [];
      Object.assign(gateway, {
        repositoryPins: async (request: {
          pins: unknown;
          restore_failed?: unknown;
        }) => {
          steps.push(
            request.restore_failed === undefined
              ? { pins: request.pins }
              : { pins: request.pins, restore_failed: request.restore_failed },
          );
          return answer(request.pins);
        },
      });
      const warnings: string[] = [];
      // The ids each write of the engine's routes covered.
      const routes: string[][] = [];
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        void (async () => {
          while (early && gateway.attachReports.length === 0) {
            await Bun.sleep(1);
          }
          finish(run, sent);
        })();
      };
      const worker = new WorkerHost({
        checkpoints: {
          ...unwiredCheckpoints,
          ...(placed && {
            restorePlan: async () => ({
              mode: "new" as const,
              placedRepositories: placed,
            }),
          }),
        },
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        gateway,
        logger: {
          info: () => {},
          warn: (event) => warnings.push(event),
          error: () => {},
        },
        repositoryRoutes: async (workspace) => {
          routes.push(
            (workspace.additional_repositories ?? []).map(({ id }) => id),
          );
          return true;
        },
        runtimes: {
          launcherFor: () => ({
            start: () => {
              steps.push("started");
              return run;
            },
          }),
        },
        timeouts: { ...timeouts, heartbeatIntervalMs: 2 },
        workspace: {
          ...noWorkspace,
          attachRepositories: async (input) => {
            if (input.placed) steps.push({ placed: input.placed });
            const took = new Map([
              ["docs", fetchedAt],
              ["wiki", wiki.commit],
              ...more.map((entry): [string, string] => [entry.id, fetchedAt]),
            ]);
            for (const id of failed) took.delete(id);
            return { attached: [...took.keys()], failed, commits: took };
          },
          attachRepository: async (repository) => {
            steps.push({ refetched: repository });
            return repository.commit ?? fetchedAt;
          },
        },
      });
      gateway.enqueue("hello");
      return { gateway, routes, steps, warnings, worker };
    }

    test("reports only what it fetched unpinned, and fetches nothing again when that is kept", async () => {
      const { steps, worker } = pinning(async (pins) => ({
        pins: pins as Array<{ repository_id: string; commit: string }>,
      }));
      const summary = await worker.runLoop();
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      expect(steps).toEqual([
        { pins: [{ repository_id: "docs", commit: fetchedAt }] },
        "started",
      ]);
    });

    test("reports one the restore placed though it was pinned, and leaves it where it is whatever pin is kept", async () => {
      const { steps, worker } = pinning(
        async () => ({
          pins: [
            { repository_id: "docs", commit: fetchedAt },
            { repository_id: "wiki", commit: "c".repeat(40) },
          ],
        }),
        false,
        0,
        [],
        ["wiki"],
      );
      await worker.runLoop();
      expect(steps).toEqual([
        { placed: ["wiki"] },
        {
          pins: [
            { repository_id: "docs", commit: fetchedAt },
            { repository_id: "wiki", commit: wiki.commit },
          ],
        },
        "started",
      ]);
    });

    test("reports more repositories than one request carries in batches the route accepts", async () => {
      const { steps, worker } = pinning(
        async (pins) => ({
          pins: pins as Array<{ repository_id: string; commit: string }>,
        }),
        false,
        REPOSITORY_PINS_MAX,
      );
      const summary = await worker.runLoop();
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      const sizes = steps.map((step) =>
        typeof step === "object" && step !== null && "pins" in step
          ? (step.pins as unknown[]).length
          : step,
      );
      expect(sizes).toEqual([REPOSITORY_PINS_MAX, 1, "started"]);
    });

    test("fetches the session's pin instead when another attempt pinned first", async () => {
      const first = "c".repeat(40);
      const { steps, worker } = pinning(async () => ({
        pins: [{ repository_id: "docs", commit: first }],
      }));
      await worker.runLoop();
      expect(steps).toEqual([
        { pins: [{ repository_id: "docs", commit: fetchedAt }] },
        { refetched: { ...docs, commit: first } },
        "started",
      ]);
    });

    test("an attach order handed out before the pins were kept fetches the pin, not the branch's tip", async () => {
      const first = "c".repeat(40);
      const { gateway, steps, worker } = pinning(
        async () => ({ pins: [{ repository_id: "docs", commit: first }] }),
        "docs",
      );
      await worker.runLoop();
      expect(steps.filter((step) => step !== "started")).toEqual([
        { pins: [{ repository_id: "docs", commit: fetchedAt }] },
        { refetched: { ...docs, commit: first } },
        { refetched: { ...docs, commit: first } },
      ]);
      expect(gateway.attachReports).toEqual([
        {
          repository_id: "docs",
          receipt_id: "r-1",
          status: "attached",
          commit: first,
        },
      ]);
    });

    test("reports a pinned repository it could not fetch, routes it no more, and no order of the attempt takes that commit again", async () => {
      const { gateway, routes, steps, warnings, worker } = pinning(
        async (pins) => ({
          pins: pins as Array<{ repository_id: string; commit: string }>,
        }),
        "wiki",
        0,
        ["wiki"],
      );
      const summary = await worker.runLoop();
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      const { commit: _lost, ...unpinned } = wiki;
      expect(steps.filter((step) => step !== "started")).toEqual([
        {
          pins: [{ repository_id: "docs", commit: fetchedAt }],
          restore_failed: [{ repository_id: "wiki", commit: wiki.commit }],
        },
        { refetched: unpinned },
      ]);
      expect(gateway.attachReports).toEqual([
        {
          repository_id: "wiki",
          receipt_id: "r-1",
          status: "attached",
          commit: fetchedAt,
        },
      ]);
      expect(warnings).toContain("worker.workspace.restore_failed");
      // Routed again only once the order fetched it anew.
      expect(routes).toEqual([["docs", "wiki"], ["docs"], ["docs", "wiki"]]);
    });

    test("reports a restore failure alone when nothing was fetched unpinned", async () => {
      const { routes, steps, worker } = pinning(
        async () => ({ pins: [] }),
        false,
        0,
        ["docs", "wiki"],
      );
      const summary = await worker.runLoop();
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      expect(steps).toEqual([
        {
          pins: [],
          restore_failed: [{ repository_id: "wiki", commit: wiki.commit }],
        },
        "started",
      ]);
      // docs had no pin: as before, it stays for the next claim to fetch.
      expect(routes).toEqual([["docs", "wiki"], ["docs"]]);
    });

    test("a control-host without the route leaves the run unpinned", async () => {
      const { steps, warnings, worker } = pinning(async () => {
        throw new WorkerGatewayRequestError(404, null, "Not Found", false);
      });
      const summary = await worker.runLoop();
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      expect(steps.at(-1)).toBe("started");
      expect(warnings).toContain("worker.workspace.pins_unsupported");
    });

    test("any other failure fails the claim before the engine starts", async () => {
      const { gateway, steps, worker } = pinning(async () => {
        throw new WorkerGatewayRequestError(
          400,
          "BAD_REQUEST",
          "bad pins",
          false,
        );
      });
      const summary = await worker.runLoop();
      expect(summary.outcome).toBe("failed");
      expect(steps).not.toContain("started");
      expect(gateway.releases).toHaveLength(1);
    });
  });

  test("an attachment handed out before the workspace is prepared waits for it", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.attachOrders = [
      {
        id: "docs",
        url: "https://github.com/acme/docs.git",
        branch: "main",
        receipt_id: "r-1",
      },
    ];
    const steps: string[] = [];
    const run = new ScriptedRun();
    run.onSend = (sent) => {
      void (async () => {
        while (gateway.attachReports.length === 0) await Bun.sleep(1);
        finish(run, sent);
      })();
    };
    const worker = new WorkerHost({
      checkpoints: unwiredCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      runtimes: { launcherFor: () => ({ start: () => run }) },
      // Heartbeats while the workspace is prepared bring the order early.
      timeouts: { ...timeouts, heartbeatIntervalMs: 2 },
      workspace: {
        ...noWorkspace,
        prepare: async () => {
          steps.push("preparing");
          await Bun.sleep(40);
          steps.push("prepared");
          return "reuse";
        },
        attachRepository: async () => {
          steps.push("fetched");
          return "f".repeat(40);
        },
      },
    });
    gateway.enqueue("hello");
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
    expect(steps).toEqual(["preparing", "prepared", "fetched"]);
  });

  test("finalizes without taking a checkpoint lease when the run takes no checkpoints", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    const warnings: string[] = [];
    const { gateway, worker } = host(run, {
      info: () => {},
      warn: (event) => warnings.push(event),
      error: () => {},
    });
    gateway.enqueue("hello");

    const summary = await worker.runLoop();

    expect(run.leases).toBe(0);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(gateway.finalized.map((request) => request.checkpoint)).toEqual([
      null,
    ]);
    // Not a checkpoint that failed: none was tried.
    expect(warnings).not.toContain("worker.checkpoint.rejected");
  });

  test("a drain does not park a run that takes no checkpoints, though the run says it could", async () => {
    const run = new ScriptedRun();
    run.parkable = () => ({ ok: true, resume: "scripted-session" });
    run.onSend = (sent) => call(run, sent, "c1");
    run.onAnswer = (answer) => {
      if (answer.kind === "cancelled") run.abort();
    };
    const warnings: string[] = [];
    const { gateway, worker } = host(run, {
      info: () => {},
      warn: (event) => warnings.push(event),
      error: () => {},
    });
    gateway.enqueue("hello");
    const loop = worker.runLoop();
    await waitFor(() => gateway.registrations.length === 1, "the request");

    worker.drain("received SIGTERM");
    await loop;

    expect(warnings).toContain("worker.park.unavailable");
    expect(run.answers.map((answer) => answer.kind)).toEqual(["cancelled"]);
    expect(run.answers[0]).not.toMatchObject({ reason: "park" });
  });

  test("a grant whose allow came too late for its call is not spent, and is reported unused", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => {
      call(run, sent, "c1");
      // The engine aborts the call before the allow lands, then ends.
      setTimeout(() => finish(run, sent), 20);
    };
    run.answer = async (answer) => {
      run.answers.push(answer);
      return "stale";
    };
    const { gateway, worker } = host(run);
    gateway.grants = [
      {
        request_id: "req_parked_c1",
        turn_id: "1",
        tool: "shell",
        input_hash: approvalInputHash("shell", { command: "run c1" }),
      },
    ];
    gateway.enqueue("hello");

    await worker.runLoop();

    expect(run.answers.map((answer) => answer.kind)).toEqual(["selected"]);
    expect(gateway.registrations).toEqual([]);
    expect(gateway.delivered).toEqual([
      { request_id: "req_parked_c1", outcome: "grant_unused" },
    ]);
  });

  test("a grant the person also allowed for the session hands the run only this call, and an older grant no more", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => {
      call(run, sent, "c1");
      call(run, sent, "c2");
      setTimeout(() => finish(run, sent), 20);
    };
    const { gateway, worker } = host(run);
    gateway.grants = [
      {
        request_id: "req_parked_c1",
        turn_id: "1",
        tool: "shell",
        input_hash: approvalInputHash("shell", { command: "run c1" }),
        remember_offer: [{ tool_name: "shell", rule_content: "run:*" }],
      },
      {
        request_id: "req_parked_c2",
        turn_id: "1",
        tool: "shell",
        input_hash: approvalInputHash("shell", { command: "run c2" }),
      },
    ];
    gateway.enqueue("hello");

    await worker.runLoop();

    const [first, second] = run.answers;
    expect(first).toMatchObject({ kind: "selected", optionKind: "allow_once" });
    expect(first).not.toHaveProperty("remember");
    expect(second).toMatchObject({ kind: "selected" });
    expect(second).not.toHaveProperty("remember");
  });

  describe("a session allow, held by the host and judged before each call it covers", () => {
    const parked = (): PermissionGrant => ({
      request_id: "req_parked_c1",
      turn_id: "1",
      tool: "shell",
      input_hash: approvalInputHash("shell", { command: "run c1" }),
      remember_offer: [{ tool_name: "shell", rule_content: "run:*" }],
    });
    // The parked grant's own check comes first; these are the later calls'.
    const sessionChecks = (checks: readonly { allow: string }[]) =>
      checks.filter((check) => check.allow === "session");

    test("a later call offering the same rule is allowed without a card while its giver still may", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => call(run, sent, "c2", RUN_RULE), 5);
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.grants = [parked()];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(gateway.allowChecks).toMatchObject([
        {
          turn_id: "1",
          allow: "grant",
          request_id: "req_parked_c1",
          tool_call_id: "c1",
        },
        {
          turn_id: "1",
          allow: "session",
          request_id: "req_parked_c1",
          tool_call_id: "c2",
          input_hash: approvalInputHash("shell", { command: "run c2" }),
        },
      ]);
      expect(gateway.registrations).toEqual([]);
      expect(run.answers[1]).toEqual({
        kind: "selected",
        optionKind: "allow_once",
        localId: "local-c2",
        inputHash: approvalInputHash("shell", { command: "run c2" }),
      });
    });

    test.each(["stale", "unknown"] as const)(
      "a resumed allow the run calls %s covers no later call",
      async (result) => {
        const run = new ScriptedRun();
        run.answerResult = result;
        run.onSend = (sent) => {
          call(run, sent, "c1");
          setTimeout(() => call(run, sent, "c2", RUN_RULE), 5);
          setTimeout(() => finish(run, sent), 40);
        };
        const { gateway, worker } = host(run);
        gateway.grants = [parked()];
        gateway.enqueue("hello");

        await worker.runLoop();

        expect(sessionChecks(gateway.allowChecks)).toEqual([]);
        expect(gateway.registrations).toHaveLength(1);
      },
    );

    test("once its giver no longer may, the call is put to a person and the allow is dropped", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => call(run, sent, "c2", RUN_RULE), 5);
        setTimeout(() => call(run, sent, "c3", RUN_RULE), 20);
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.grants = [parked()];
      gateway.allowed = (check) => check.allow === "grant";
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(sessionChecks(gateway.allowChecks)).toHaveLength(1);
      expect(gateway.registrations.map((entry) => entry.request.kind)).toEqual([
        "permission",
        "permission",
      ]);
    });

    describe("an allow the gateway could not check", () => {
      const undecided = () =>
        new WorkerGatewayRequestError(
          503,
          "BACKEND_UNAVAILABLE",
          "The session allow could not be checked: storage is unavailable",
          true,
        );
      // The retry's waits are recorded and cut short; the heartbeat's are kept.
      const retrySleep =
        (slept: number[], realMs = 1) =>
        async (ms: number) => {
          if (ms > 4_000) return Bun.sleep(ms);
          slept.push(ms);
          await Bun.sleep(realMs);
        };
      const run = () => {
        const scripted = new ScriptedRun();
        scripted.onSend = (sent) => {
          call(scripted, sent, "c1");
          setTimeout(() => call(scripted, sent, "c2", RUN_RULE), 5);
          // Well after the retries, whose waits are cut to 1 ms.
          setTimeout(() => finish(scripted, sent), 300);
        };
        return scripted;
      };

      test("is asked again after a wait, and allowed once the gateway says so", async () => {
        const slept: number[] = [];
        const scripted = run();
        const { gateway, worker } = host(
          scripted,
          undefined,
          {},
          retrySleep(slept),
        );
        gateway.grants = [parked()];
        gateway.allowCheckFailure = (check) =>
          check.allow === "session" &&
          sessionChecks(gateway.allowChecks).length === 1
            ? undecided()
            : undefined;
        gateway.enqueue("hello");

        await worker.runLoop();

        expect(slept).toEqual([1_000]);
        expect(sessionChecks(gateway.allowChecks)).toHaveLength(2);
        expect(gateway.registrations).toEqual([]);
        expect(scripted.answers[1]).toMatchObject({
          kind: "selected",
          optionKind: "allow_once",
          localId: "local-c2",
        });
      });

      test("still undecided at the 20 s cap, it does not stand: the call is put to a person, never allowed", async () => {
        const slept: number[] = [];
        const scripted = run();
        const { gateway, worker } = host(
          scripted,
          undefined,
          {},
          retrySleep(slept),
        );
        gateway.grants = [parked()];
        gateway.allowCheckFailure = (check) =>
          check.allow === "session" ? undecided() : undefined;
        gateway.enqueue("hello");

        await worker.runLoop();

        // Asked at 0, 1, 3, 7, 11, 15 and 19 s; a wait to 20 s would leave
        // no time to ask.
        expect(slept).toEqual([1_000, 2_000, 4_000, 4_000, 4_000, 4_000]);
        expect(sessionChecks(gateway.allowChecks)).toHaveLength(7);
        expect(gateway.registrations).toHaveLength(1);
        expect(scripted.answers.slice(1)).not.toContainEqual(
          expect.objectContaining({ localId: "local-c2", kind: "selected" }),
        );
      });

      test("an allow that comes after the hold is not taken", async () => {
        const slept: number[] = [];
        const scripted = new ScriptedRun();
        scripted.onSend = (sent) => {
          call(scripted, sent, "c1");
          setTimeout(() => call(scripted, sent, "c2", RUN_RULE), 5);
          setTimeout(() => finish(scripted, sent), 6_500);
        };
        const { gateway, worker } = host(
          scripted,
          undefined,
          {},
          retrySleep(slept),
        );
        gateway.grants = [parked()];
        // Undecided five times; the sixth ask, at 15 s with 5 s of the hold
        // left (the waits are cut short, the ask's own time is not), says
        // yes after 5.5 s.
        gateway.allowCheckDelay = (check) =>
          check.allow === "session" &&
          sessionChecks(gateway.allowChecks).length === 6
            ? 5_500
            : 0;
        gateway.allowCheckFailure = (check) =>
          check.allow === "session" &&
          sessionChecks(gateway.allowChecks).length <= 5
            ? undecided()
            : undefined;
        gateway.enqueue("hello");

        await worker.runLoop();

        expect(sessionChecks(gateway.allowChecks)).toHaveLength(6);
        expect(gateway.registrations).toHaveLength(1);
        expect(scripted.answers.slice(1)).not.toContainEqual(
          expect.objectContaining({ localId: "local-c2", kind: "selected" }),
        );
      }, 15_000);

      test("a call the run settles itself meanwhile is asked about no more", async () => {
        const slept: number[] = [];
        const scripted = new ScriptedRun();
        scripted.onSend = (sent) => {
          call(scripted, sent, "c1");
          setTimeout(() => call(scripted, sent, "c2", RUN_RULE), 5);
          setTimeout(
            () =>
              scripted.push({
                type: "approval.resolved",
                localId: "local-c2",
                outcome: "withdrawn",
              }),
            40,
          );
          setTimeout(() => finish(scripted, sent), 300);
        };
        const { gateway, worker } = host(
          scripted,
          undefined,
          {},
          retrySleep(slept, 20),
        );
        gateway.grants = [parked()];
        gateway.allowCheckFailure = (check) =>
          check.allow === "session" ? undecided() : undefined;
        gateway.enqueue("hello");

        await worker.runLoop();

        expect(sessionChecks(gateway.allowChecks).length).toBeLessThan(7);
        expect(gateway.registrations).toEqual([]);
        expect(scripted.answers).toHaveLength(1);
      });

      test("a refusal is not asked again", async () => {
        const slept: number[] = [];
        const scripted = run();
        const { gateway, worker } = host(
          scripted,
          undefined,
          {},
          retrySleep(slept),
        );
        gateway.grants = [parked()];
        gateway.allowCheckFailure = (check) =>
          check.allow === "session"
            ? new WorkerGatewayRequestError(403, "FORBIDDEN", "refused", false)
            : undefined;
        gateway.enqueue("hello");

        await worker.runLoop();

        expect(slept).toEqual([]);
        expect(sessionChecks(gateway.allowChecks)).toHaveLength(1);
        expect(gateway.registrations).toHaveLength(1);
      });
    });

    test("a call the run settles itself while its allow is checked is neither allowed nor put to a person", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => call(run, sent, "c2", RUN_RULE), 5);
        setTimeout(
          () =>
            run.push({
              type: "approval.resolved",
              localId: "local-c2",
              outcome: "withdrawn",
            }),
          15,
        );
        setTimeout(() => finish(run, sent), 80);
      };
      const { gateway, worker } = host(run);
      gateway.grants = [parked()];
      gateway.allowed = (check) => check.allow === "grant";
      gateway.allowCheckDelay = (check) => (check.allow === "session" ? 40 : 0);
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(sessionChecks(gateway.allowChecks)).toHaveLength(1);
      expect(gateway.registrations).toEqual([]);
      expect(run.answers).toHaveLength(1);
    });

    test("an allow that comes back after its turn ended is not given to the run", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => call(run, sent, "c2", RUN_RULE), 5);
        setTimeout(() => finish(run, sent), 15);
      };
      const { gateway, worker } = host(run);
      gateway.grants = [parked()];
      gateway.allowCheckDelay = (check) => (check.allow === "session" ? 40 : 0);
      gateway.enqueue("hello");

      await worker.runLoop();
      await Bun.sleep(60);

      expect(sessionChecks(gateway.allowChecks)).toHaveLength(1);
      expect(gateway.registrations).toEqual([]);
      expect(run.answers.at(-1)).toMatchObject({
        kind: "cancelled",
        message: "The turn ended before the call was allowed",
      });
    });

    test("a call offering another rule, or none, is put to a person without asking", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => {
          call(run, sent, "c2", [{ toolName: "shell", ruleContent: "rm:*" }]);
          call(run, sent, "c3");
        }, 5);
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.grants = [parked()];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(sessionChecks(gateway.allowChecks)).toEqual([]);
      expect(gateway.registrations).toHaveLength(2);
    });
  });

  describe("a parked grant, judged again before the call it allows", () => {
    const grant = (id: string, command: string, remember = false) => ({
      request_id: id,
      turn_id: "1",
      tool: "shell",
      input_hash: approvalInputHash("shell", { command }),
      ...(remember
        ? { remember_offer: [{ tool_name: "shell", rule_content: "run:*" }] }
        : {}),
    });

    test("a grant whose giver no longer may is given up and its call put to a person", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.allowed = () => false;
      gateway.grants = [grant("req_parked_c1", "run c1")];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(gateway.allowChecks).toMatchObject([
        { allow: "grant", request_id: "req_parked_c1", tool_call_id: "c1" },
      ]);
      expect(run.answers).not.toContainEqual(
        expect.objectContaining({ kind: "selected", optionKind: "allow_once" }),
      );
      expect(gateway.registrations).toHaveLength(1);
      expect(gateway.delivered).toEqual([
        { request_id: "req_parked_c1", outcome: "grant_unused" },
      ]);
    });

    test("a grant given up is not covered by a session allow instead", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c0");
        setTimeout(() => call(run, sent, "c1", RUN_RULE), 5);
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      // The first grant holds a session allow for run:*; the second one's
      // giver no longer may, while the session allow would still stand.
      gateway.allowed = (check) =>
        check.allow === "session" || check.request_id === "req_parked_c0";
      gateway.grants = [
        grant("req_parked_c0", "run c0", true),
        grant("req_parked_c1", "run c1"),
      ];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(gateway.allowChecks.map((check) => check.allow)).toEqual([
        "grant",
        "grant",
      ]);
      expect(gateway.registrations.map((entry) => entry.announce)).toEqual([
        { tool: "shell", tool_use_id: "c1" },
      ]);
      expect(run.answers).not.toContainEqual(
        expect.objectContaining({ localId: "local-c1", kind: "selected" }),
      );
    });

    test("a grant does not answer what an MCP server asks about the same call", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1", undefined, {
          server: "drive",
          message: "Allow this action?",
          options: [{ value: "ALLOW_ONCE", label: "Allow once" }],
          key: "k",
          field: "f",
          state_sha256: null,
          contents: [],
        });
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.grants = [grant("req_parked_c1", "run c1")];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(gateway.registrations).toHaveLength(1);
      expect(gateway.registrations[0]).not.toHaveProperty("checkpoint");
      expect(run.answers).not.toContainEqual(
        expect.objectContaining({ kind: "selected" }),
      );
    });

    test("a grant whose giver still may allows its call once, as before", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.grants = [grant("req_parked_c1", "run c1")];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(run.answers).toEqual([
        {
          kind: "selected",
          optionKind: "allow_once",
          localId: "local-c1",
          inputHash: approvalInputHash("shell", { command: "run c1" }),
        },
      ]);
      expect(gateway.registrations).toEqual([]);
      expect(gateway.delivered).toEqual([
        { request_id: "req_parked_c1", outcome: "grant_consumed" },
      ]);
    });

    test("a control-host without the check (404) spends no grant: the call goes to a person", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.allowCheckFailure = () =>
        new WorkerGatewayRequestError(404, "NOT_FOUND", "Not found", false);
      gateway.grants = [grant("req_parked_c1", "run c1")];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(run.answers).not.toContainEqual(
        expect.objectContaining({ kind: "selected" }),
      );
      expect(gateway.registrations).toHaveLength(1);
      expect(gateway.delivered).toEqual([
        { request_id: "req_parked_c1", outcome: "grant_unused" },
      ]);
    });

    test("a grant whose requester a caller limit now refuses is given up and its call refused, not asked", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.callerLimited = () => "tool";
      gateway.grants = [grant("req_parked_c1", "run c1")];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(run.answers).toEqual([
        {
          kind: "cancelled",
          reason: "refused",
          message:
            "A limit set on the people who use this agent does not allow this tool",
          localId: "local-c1",
          inputHash: approvalInputHash("shell", { command: "run c1" }),
        },
      ]);
      expect(gateway.registrations).toEqual([]);
      expect(gateway.delivered).toEqual([
        { request_id: "req_parked_c1", outcome: "grant_unused" },
      ]);
    });

    test("a first /allow-check answer that comes past the hold spends no grant: the call goes to a person", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => finish(run, sent), 400);
      };
      const { gateway, worker } = host(run, undefined, {
        allowCheckHoldMs: 60,
      });
      gateway.allowCheckDelay = () => 150;
      gateway.grants = [grant("req_parked_c1", "run c1")];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(gateway.allowChecks).toHaveLength(1);
      expect(run.answers).not.toContainEqual(
        expect.objectContaining({ kind: "selected" }),
      );
      expect(gateway.registrations).toHaveLength(1);
      expect(gateway.delivered).toEqual([
        { request_id: "req_parked_c1", outcome: "grant_unused" },
      ]);
    });

    test("a grant still in its check when the turn ends is reported unused by the turn's end", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => finish(run, sent), 20);
      };
      const { gateway, worker } = host(run);
      gateway.allowCheckDelay = () => 300;
      gateway.grants = [grant("req_parked_c1", "run c1")];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(gateway.delivered).toEqual([
        { request_id: "req_parked_c1", outcome: "grant_unused" },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(run.answers).not.toContainEqual(
        expect.objectContaining({ kind: "selected" }),
      );
    });

    test("a session allow a grant left is checked only once the grant's spending has landed", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c1");
        setTimeout(() => call(run, sent, "c2", RUN_RULE), 20);
        setTimeout(() => finish(run, sent), 400);
      };
      const { gateway, worker } = host(run);
      gateway.pendingControlDelay = (request) =>
        (request.delivered?.length ?? 0) > 0 ? 100 : 0;
      // As the gateway does: the session part counts once the grant is spent.
      gateway.allowed = (check) =>
        check.allow === "grant" ||
        gateway.delivered.some(
          (item) =>
            item.request_id === "req_parked_c1" &&
            item.outcome === "grant_consumed",
        );
      gateway.grants = [grant("req_parked_c1", "run c1", true)];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(gateway.allowChecks.map((check) => check.allow)).toEqual([
        "grant",
        "session",
      ]);
      expect(gateway.registrations).toEqual([]);
      expect(run.answers.map((answer) => answer.kind)).toEqual([
        "selected",
        "selected",
      ]);
    });

    test("a session allow whose requester a caller limit now refuses is dropped and its call refused, not asked", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => {
        call(run, sent, "c0");
        setTimeout(() => call(run, sent, "c1", RUN_RULE), 5);
        setTimeout(() => call(run, sent, "c2", RUN_RULE), 20);
        setTimeout(() => finish(run, sent), 40);
      };
      const { gateway, worker } = host(run);
      gateway.callerLimited = (check) =>
        check.allow === "session" ? "mcp_server" : undefined;
      gateway.grants = [grant("req_parked_c0", "run c0", true)];
      gateway.enqueue("hello");

      await worker.runLoop();

      expect(run.answers[1]).toMatchObject({
        kind: "cancelled",
        reason: "refused",
        message:
          "A limit set on the people who use this agent does not allow this mcp server",
        localId: "local-c1",
      });
      // Dropped: the next call it would have covered goes to a person.
      expect(gateway.allowChecks.map((check) => check.tool_call_id)).toEqual([
        "c0",
        "c1",
      ]);
      expect(gateway.registrations.map((entry) => entry.announce)).toEqual([
        { tool: "shell", tool_use_id: "c2" },
      ]);
    });
  });

  test("still takes the lease when the run takes checkpoints", async () => {
    const run = new ScriptedRun();
    run.capabilities = {
      ...run.capabilities,
      effective: { ...run.capabilities.effective, checkpoint: true },
    };
    run.onSend = (sent) => finish(run, sent);
    const { gateway, worker } = host(run);
    gateway.enqueue("hello");

    await worker.runLoop();

    expect(run.leases).toBe(1);
  });

  describe("a claim that needs features", () => {
    const runtimeConfig: RuntimeConfig = {
      model: "fake-model",
      tools: [],
      permission_mode: "auto",
      provider: {
        kind: "anthropic",
        endpoint: "http://127.0.0.1:4000",
        auth: { kind: "egress_token", token: "t" },
      },
      mcp_servers: [
        {
          name: "docs",
          endpoint: "https://mcp.example.invalid/mcp",
          binding: `sha256:${"0".repeat(64)}`,
          access: { kind: "egress_token", token: "t" },
        },
      ],
    };

    function claimHost(run: ScriptedRun) {
      const gateway = new FakeWorkerGateway({
        runtimeConfig: structuredClone(runtimeConfig),
      });
      const worker = new WorkerHost({
        checkpoints: unwiredCheckpoints,
        execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
        gateway,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        runtimes: { launcherFor: () => ({ start: () => run }) },
        timeouts,
        workspace: noWorkspace,
      });
      return { gateway, worker };
    }

    test("is refused before any input when the run offers neither, naming both", async () => {
      const run = new ScriptedRun();
      run.onSend = (sent) => finish(run, sent);
      const { gateway, worker } = claimHost(run);
      gateway.enqueue("hello");

      const summary = await worker.runLoop();

      const reason =
        "Runtime claude_agent_sdk 0.3.319 cannot run this session's settings: it does not support mcp, classifier_review";
      expect(summary).toEqual({ outcome: "failed", reason, turns: [] });
      expect(run.inputs).toEqual([]);
      expect(gateway.releases.map((request) => request.reason)).toEqual([
        reason,
      ]);
    });

    test("runs as before when the run offers them, emulated mcp included", async () => {
      const run = new ScriptedRun();
      const { effective } = run.capabilities;
      run.capabilities = {
        ...run.capabilities,
        effective: {
          ...effective,
          mcp: "emulated",
          permissionModes: { ...effective.permissionModes, auto: "native" },
        },
      };
      run.onSend = (sent) => finish(run, sent);
      const { gateway, worker } = claimHost(run);
      gateway.enqueue("hello");

      const summary = await worker.runLoop();

      expect(summary.turns).toEqual([
        { turnId: "1", status: "completed", reason: null },
      ]);
      expect(run.inputs).toHaveLength(1);
    });
  });

  test("waits for a run that is still closing before it releases", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    let closed = false;
    run.closing = async () => {
      await Bun.sleep(100);
      closed = true;
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("hello");

    await worker.runLoop();

    expect(closed).toBe(true);
    expect(gateway.releases).toHaveLength(1);
  });

  test("reports a close that fails instead of leaving it unhandled", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    run.closing = () => Promise.reject(new Error("engine would not stop"));
    const warned: Array<{ event: string; fields: unknown }> = [];
    const { gateway, worker } = host(run, {
      info: () => {},
      warn: (event, fields) => warned.push({ event, fields }),
      error: () => {},
    });
    gateway.enqueue("hello");

    const summary = await worker.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(warned).toContainEqual({
      event: "worker.close.failed",
      fields: { reason: "engine would not stop" },
    });
  });

  test("asks and settles an approval on each of two turns of a run that publishes no Claude tool_use", async () => {
    const run = new ScriptedRun();
    let turns = 0;
    run.onSend = (sent) => {
      turns += 1;
      const id = `call_${turns}`;
      call(run, sent, id);
      run.onAnswer = (answer) => {
        if (answer.localId === `local-${id}`) finish(run, sent);
      };
    };
    const { gateway, worker } = host(run);
    // The batch carrying the first call is held: nothing may be registered
    // for it until the gateway has stored it.
    let releaseCall: (() => void) | undefined;
    const callHeld = new Promise<void>((resolve) => {
      releaseCall = resolve;
    });
    let callSent = false;
    const append = gateway.appendEvents.bind(gateway);
    gateway.appendEvents = async (request) => {
      const carries = request.events.some(
        (event) => event.event === "system" && event.data.call === "call_1",
      );
      if (carries) {
        callSent = true;
        await callHeld;
      }
      return append(request);
    };
    gateway.enqueue("first");
    gateway.enqueue("second");
    const loop = worker.runLoop();
    await waitFor(() => callSent, "call_1 sent");
    await Bun.sleep(50);
    expect(gateway.registered()).toEqual([]);
    releaseCall?.();
    for (const id of ["call_1", "call_2"]) {
      await waitFor(
        () =>
          gateway
            .registered()
            .some((entry) => entry.announce?.tool_use_id === id),
        `${id} registered`,
      );
      gateway.answer({
        request_id: gateway.requestIdFor(id),
        kind: "permission",
        decision: "allow",
      });
    }

    const summary = await loop;

    expect(run.answers.map(({ localId, kind }) => ({ localId, kind }))).toEqual(
      [
        { localId: "local-call_1", kind: "selected" },
        { localId: "local-call_2", kind: "selected" },
      ],
    );
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "completed", reason: null },
    ]);
  });

  test("ends turns whose terminal reports no cost, with no cost recorded", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    const { gateway, worker } = host(run);
    gateway.enqueue("first");
    gateway.enqueue("second");

    const summary = await worker.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(gateway.finalized.map((entry) => entry.terminal.cost_usd)).toEqual([
      null,
      null,
    ]);
  });

  test("charges a turn what the terminals it did not settle reported", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => {
      // A terminal for an input that is not this turn's settles nothing.
      run.push(
        turnEnded(
          { ...sent, uuid: "someone-else" },
          { cost: { deltaUsd: 0.25, countRestarted: false, unknown: false } },
        ),
      );
      finish(run, sent, {
        cost: { deltaUsd: 0.5, countRestarted: false, unknown: false },
      });
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("hello");

    await worker.runLoop();

    expect(gateway.finalized.map((entry) => entry.terminal.cost_usd)).toEqual([
      0.75,
    ]);
  });

  test("leaves what a turn of unknown cost carried for the next turn that reports", async () => {
    const run = new ScriptedRun();
    let turns = 0;
    run.onSend = (sent) => {
      turns += 1;
      if (turns === 1) {
        run.push(
          turnEnded(
            { ...sent, uuid: "someone-else" },
            { cost: { deltaUsd: 0.25, countRestarted: false, unknown: false } },
          ),
        );
        finish(run, sent);
        return;
      }
      finish(run, sent, {
        cost: { deltaUsd: 0.5, countRestarted: false, unknown: false },
      });
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("first");
    gateway.enqueue("second");

    await worker.runLoop();

    expect(gateway.finalized.map((entry) => entry.terminal.cost_usd)).toEqual([
      null,
      0.75,
    ]);
  });

  test("cancels an approval the turn waits on when it is interrupted, and records the interrupt rather than a deny", async () => {
    const run = new ScriptedRun();
    run.onSend = (sent) => {
      call(run, sent, "call_wait");
      run.interrupt = async () => {
        finish(run, sent, { abortedByStop: true });
        return { stillQueued: [] };
      };
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("deploy");
    const loop = worker.runLoop();
    await waitFor(() => gateway.registered().length === 1, "the registration");
    gateway.interrupt("1");

    await loop;

    expect(run.answers).toEqual([
      expect.objectContaining({
        localId: "local-call_wait",
        kind: "cancelled",
        reason: "interrupt",
      }),
    ]);
    expect(gateway.settled).toEqual([
      {
        request_id: gateway.requestIdFor("call_wait"),
        outcome: "cancelled",
        reason: "interrupt",
      },
    ]);
  });

  test.each([
    ["applied", { outcome: "answered", answer_result: "applied" }],
    ["unknown", { outcome: "answered", answer_result: "unknown" }],
    ["stale", { outcome: "cancelled", answer_result: "stale" }],
  ] as const)(
    "reports what the run made of an answer it called %s",
    async (result, settled) => {
      const run = new ScriptedRun();
      run.answerResult = result;
      run.onSend = (sent) => {
        call(run, sent, "call_said");
        run.onAnswer = () => finish(run, sent);
      };
      const { gateway, worker } = host(run);
      gateway.enqueue("hello");
      const loop = worker.runLoop();
      await waitFor(
        () => gateway.registered().length === 1,
        "the registration",
      );
      gateway.answer({
        request_id: gateway.requestIdFor("call_said"),
        kind: "permission",
        decision: "allow",
      });

      await loop;

      expect(gateway.settled).toEqual([
        { request_id: gateway.requestIdFor("call_said"), ...settled },
      ]);
    },
  );

  test("counts the tool call wait from when the run asked, not from when the host heard", async () => {
    const run = new ScriptedRun();
    const waitMs = 400;
    let answeredAfter: number | undefined;
    run.onSend = (sent) => {
      const input = { command: "ls" };
      const pushedAt = performance.now();
      run.onAnswer = () => {
        answeredAfter = performance.now() - pushedAt;
        finish(run, sent);
      };
      // The run held this request most of the wait already; its call never
      // comes.
      run.push({
        type: "approval.requested",
        request: {
          localId: "local-late",
          toolCallId: "call_never",
          tool: { name: "shell", input },
          inputHash: approvalInputHash("shell", input),
          askedAt: pushedAt - (waitMs - 50),
          kind: "permission",
          display: input,
        },
      });
    };
    const { gateway, worker } = host(run, undefined, {
      toolUseFrameWaitMs: waitMs,
    });
    gateway.enqueue("hello");

    await worker.runLoop();

    expect(run.answers).toEqual([
      expect.objectContaining({
        localId: "local-late",
        kind: "cancelled",
        reason: "refused",
      }),
    ]);
    expect(answeredAfter).toBeLessThan(waitMs / 2);
  });

  test("keeps a late event for the previous input out of the turn that named its own", async () => {
    const run = new ScriptedRun();
    const sent: AgentInput[] = [];
    const lifecycle = (id: string, inputs: readonly string[]) =>
      publicEvent(id, "system", { type: "system", subtype: id }, inputs);
    run.onSend = (input) => {
      sent.push(input);
      const [first, second] = sent;
      if (second === undefined) {
        if (first !== undefined) finish(run, first);
        return;
      }
      run.push(
        lifecycle("second_queued", [second.uuid]),
        // The previous input's own word, after the next one was named.
        lifecycle("first_completed", [first?.uuid ?? ""]),
        lifecycle("unnamed", []),
      );
      finish(run, second);
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("first");
    gateway.enqueue("second");

    await worker.runLoop();

    const turnOf = new Map(
      gateway.batches.flatMap((batch) =>
        batch.events.flatMap((event) =>
          event.event === "system" ? [[event.data.subtype, batch.turn_id]] : [],
        ),
      ),
    );
    expect(Object.fromEntries(turnOf)).toMatchObject({
      second_queued: "2",
      first_completed: null,
      unnamed: "2",
    });
  });

  test("enters a turn on an input named by a message that published nothing", async () => {
    const run = new ScriptedRun();
    const sent: AgentInput[] = [];
    run.onSend = (input) => {
      sent.push(input);
      const [first, second] = sent;
      if (second === undefined) {
        if (first !== undefined) finish(run, first);
        return;
      }
      run.push(
        { type: "inputs.named", inputs: [second.uuid] },
        publicEvent("unnamed", "system", {
          type: "system",
          subtype: "unnamed",
        }),
      );
      finish(run, second);
    };
    const { gateway, worker } = host(run);
    gateway.enqueue("first");
    gateway.enqueue("second");

    await worker.runLoop();

    const unnamed = gateway.batches.find((batch) =>
      batch.events.some(
        (event) => event.event === "system" && event.data.subtype === "unnamed",
      ),
    );
    expect(unnamed?.turn_id).toBe("2");
  });
});
