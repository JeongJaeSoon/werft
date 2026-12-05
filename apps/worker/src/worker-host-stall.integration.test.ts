import { afterEach, describe, expect, test } from "bun:test";
import { type RuntimeConfig, TURN_STALLED_REASON } from "@werft-ai/contracts";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import {
  type FakeAnthropicServer,
  type FakeReply,
  type RecordedRequest,
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";

import { runtimeStart } from "./composition.ts";
import type { WorkerTimeouts } from "./config.ts";
import { EngineProcesses } from "./engine-processes.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { type RuntimeRegistry, WorkerHost } from "./worker-host.ts";

const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const MODEL = "claude-sonnet-4-5";
const STALL_AFTER_SEC = 2;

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

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

/** One turn against the installed engine, the model answering as `reply` does. */
async function runTurn(
  reply: (request: RecordedRequest) => Promise<FakeReply> | FakeReply,
) {
  isolated = await createIsolatedWorkspace({ prefix: "94s-2947-" });
  const { home, workspace } = isolated;
  const fake = startFakeAnthropicServer(reply);
  server = fake;
  const runtimeConfig: RuntimeConfig = {
    model: MODEL,
    tools: [],
    permission_mode: "default",
    provider: {
      kind: "anthropic",
      endpoint: fake.url,
      auth: { kind: "egress_token", token: "[REDACTED]" },
    },
  };
  const gateway = new FakeWorkerGateway({
    runtimeConfig,
    sessionId: SESSION_ID,
  });
  gateway.stallAfterSec = STALL_AFTER_SEC;
  gateway.enqueue("answer at length");
  const engines = new EngineProcesses();
  const module = realRuntimeFor("claude_agent_sdk");
  const runtime = module.createRuntime({
    processObserver: engines,
    stateDir: home,
  });
  const host = {
    egressCredentialUrl: fake.url.replace(/\/$/, ""),
    runtime: {
      claudeConfigDir: home,
      cwd: workspace,
      home,
      providerMaxRetries: 0,
    },
  };
  const runtimes: RuntimeRegistry = {
    launcherFor: () => ({
      start: (launch) => runtime.start(runtimeStart(host, module, launch)),
    }),
  };
  const summary = await new WorkerHost({
    checkpoints: unwiredCheckpoints,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    engines,
    gateway,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    runtimes,
    timeouts,
    workspace: noWorkspace,
  }).runLoop();
  return { gateway, summary, fake };
}

describe("WorkerHost stalled turn against the actual Claude SDK", () => {
  test("a model answer still streaming past the stall time completes, and its pieces go nowhere past the worker", async () => {
    const { gateway, summary, fake } = await runTurn(() => ({
      ...textReply("the long answer"),
      // Three stall windows, a piece every quarter second throughout.
      holdMs: STALL_AFTER_SEC * 3_000,
      holdBeatMs: 250,
    }));

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(fake.requests).toHaveLength(1);
    expect(JSON.stringify(gateway.events)).toContain("the long answer");
    const sent = JSON.stringify({
      batches: gateway.batches,
      events: gateway.events,
      finalized: gateway.finalized,
      heartbeats: gateway.heartbeats,
    });
    expect(sent).not.toContain("stream_event");
    expect(sent).not.toContain("model.activity");
    expect(sent).not.toContain("requesting");
    expect(sent).not.toContain("content_block_delta");
  }, 60_000);

  test("a model request that sends nothing at all, not even its head, is stalled", async () => {
    let cut = false;
    const { summary, fake } = await runTurn(
      (request) =>
        new Promise<FakeReply>((resolve) => {
          const late = setTimeout(
            () => resolve(textReply("too late")),
            STALL_AFTER_SEC * 3_000,
          );
          request.signal.addEventListener(
            "abort",
            () => {
              cut = true;
              clearTimeout(late);
              resolve(textReply("too late"));
            },
            { once: true },
          );
        }),
    );

    expect(summary.turns).toEqual([
      { turnId: "1", status: "failed", reason: TURN_STALLED_REASON },
    ]);
    expect(fake.requests).toHaveLength(1);
    expect(cut).toBe(true);
  }, 60_000);
});
