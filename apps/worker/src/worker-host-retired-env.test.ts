import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  BootstrapClaimRequest,
  BootstrapClaimResponse,
} from "@werft-ai/contracts";
import type { AgentInput, RuntimeStart } from "@werft-ai/runtime-core";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import { runtimeStart } from "./composition.ts";
import type { WorkerConfig, WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { WorkerHost } from "./worker-host.ts";

// An older control-host still copies a session's variables into the claim
// for a worker that announces `user_env`. This worker announces it, so such
// a session is not held back, and drops what it is sent.

const claude = realRuntimeFor("claude_agent_sdk");

const config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime"> = {
  egressCredentialUrl: "http://egress-proxy:3129",
  runtime: {
    claudeConfigDir: "/home/worker/.claude",
    cwd: "/workspace",
    home: "/home/worker",
    providerMaxRetries: 2,
  },
};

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

/** The claim of a control-host from before user variables were retired. */
class OlderGateway extends FakeWorkerGateway {
  readonly claims: BootstrapClaimRequest[] = [];

  constructor(private readonly env: Record<string, string>) {
    super();
  }

  override async bootstrapClaim(
    request: BootstrapClaimRequest,
  ): Promise<BootstrapClaimResponse> {
    this.claims.push(request);
    const claim = await super.bootstrapClaim(request);
    return {
      ...claim,
      runtime_config: { ...claim.runtime_config, env: this.env },
    };
  }
}

function finish(run: ScriptedRun, input: AgentInput): void {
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
}

describe("a claim from an older control-host that carries variables", () => {
  test("starts the session, hands the engine none of them, and never writes a value anywhere", async () => {
    const value = `FAKE-SECRET-${randomUUID()}`;
    const gateway = new OlderGateway({ REGION: value });
    const run = new ScriptedRun();
    run.onSend = (sent) => finish(run, sent);
    const starts: RuntimeStart[] = [];
    const logged: unknown[] = [];
    const log =
      (level: string) => (event: string, fields?: Record<string, unknown>) =>
        logged.push({ level, event, fields });
    const worker = new WorkerHost({
      checkpoints: unwiredCheckpoints,
      execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
      gateway,
      logger: { info: log("info"), warn: log("warn"), error: log("error") },
      runtimes: {
        launcherFor: () => ({
          start: (launch) => {
            starts.push(runtimeStart(config, claude, launch));
            return run;
          },
        }),
      },
      timeouts,
      workspace: noWorkspace,
    });
    gateway.enqueue("hello");

    const summary = await worker.runLoop();

    // The older server sees the announcement, so it hands the session over
    // instead of answering 503 until the worker gives up.
    expect(gateway.claims[0]?.capabilities?.user_env).toBe(true);
    expect(starts).toHaveLength(1);
    expect(gateway.finalized).toHaveLength(1);
    expect(run.inputs.map((input) => input.message)).toEqual(["hello"]);
    // Nothing the worker wrote holds the value: what the engine starts
    // with, its log, and every record and error it sent back.
    const written = JSON.stringify([
      starts,
      logged,
      summary,
      gateway.batches,
      gateway.events,
      gateway.finalized,
      gateway.readies,
      gateway.releases,
      gateway.heartbeats,
      gateway.registrations,
    ]);
    expect(written.length).toBeGreaterThan(0);
    expect(written).not.toContain(value);
  });
});
