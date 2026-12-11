import { describe, expect, test } from "bun:test";
import type {
  BootstrapClaimRequest,
  BootstrapClaimResponse,
} from "@werft-ai/contracts";
import type { RuntimeEvent } from "@werft-ai/runtime-core";
import type { WorkerTimeouts } from "./config.ts";
import {
  EGRESS_BIND_REVOKED_REASON,
  type EgressBindOutcome,
} from "./egress-bind.ts";
import { HttpWorkerGatewayClient } from "./gateway-client.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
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

/**
 * A host whose claim comes through the real gateway client, its token bound
 * as `outcome` says, and whose launcher keeps what the engine was given. The
 * client's bind warnings go to the host's logger, as composition sends them.
 */
function attempt(outcome: EgressBindOutcome) {
  const gateway = new FakeWorkerGateway();
  const token = `wed_${crypto.randomUUID()}`;
  const claimOf = gateway.bootstrapClaim.bind(gateway);
  const claimed: BootstrapClaimResponse[] = [];
  const binds: string[] = [];
  const warned: Array<[string, unknown]> = [];
  const logger = {
    info() {},
    warn: (event: string, fields?: unknown) => {
      warned.push([event, fields]);
    },
    error() {},
  };
  const client = new HttpWorkerGatewayClient({
    baseUrl: "http://gateway.internal",
    credential: crypto.randomUUID(),
    requestTimeoutMs: 1_000,
    fetch: async (_input, init) => {
      const claim = {
        ...(await claimOf(
          JSON.parse(String(init?.body)) as BootstrapClaimRequest,
        )),
        egress_report: { kind: "egress_token" as const, token },
      };
      claimed.push(claim);
      return Response.json(claim);
    },
    egressBind: async (asked) => {
      binds.push(asked);
      return outcome;
    },
    warn: (message, fields) => logger.warn(message, fields),
  });
  gateway.bootstrapClaim = (request) => client.bootstrapClaim(request);
  const run = new ScriptedRun();
  run.onSend = (sent) => {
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
  };
  const launches: Array<{ egressReportToken?: string }> = [];
  const worker = new WorkerHost({
    checkpoints: { restorePlan: async () => ({ mode: "new" }) } as never,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger,
    runtimes: {
      launcherFor: () => ({
        start: (launch) => {
          launches.push(launch);
          return run;
        },
      }),
    },
    timeouts,
    workspace: noWorkspace,
  });
  gateway.enqueue("one");
  return { worker, token, claimed, binds, warned, launches };
}

describe("the egress token at the attempt's start, through the worker host", () => {
  test("a bind that fails still starts the engine, once, without the token, and the worker log says so once", async () => {
    const { worker, token, claimed, binds, warned, launches } = attempt({
      bound: false,
      reason: "the egress proxy answered 400",
    });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
    expect(binds).toEqual([token]);
    // No token, so the proxy asks about no allowed address for this attempt.
    expect(launches).toHaveLength(1);
    expect(launches[0]?.egressReportToken).toBeUndefined();
    expect(
      warned.filter(([event]) => event === "worker.egress_bind.failed"),
    ).toEqual([
      [
        "worker.egress_bind.failed",
        {
          session_id: claimed[0]?.session_id,
          attempt_id: claimed[0]?.attempt_id,
          reason: "the egress proxy answered 400",
          effect:
            "the attempt starts without the workspace's allowed addresses",
        },
      ],
    ]);
    expect(JSON.stringify(warned)).not.toContain(token);
  });

  test("a bind that revoked a token bound elsewhere first starts the engine without it, and the log tells that reason apart", async () => {
    const { worker, token, warned, launches } = attempt({
      bound: false,
      reason: EGRESS_BIND_REVOKED_REASON,
    });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
    expect(launches).toHaveLength(1);
    expect(launches[0]?.egressReportToken).toBeUndefined();
    expect(
      warned
        .filter(([event]) => event === "worker.egress_bind.failed")
        .map(([, fields]) => (fields as { reason: string }).reason),
    ).toEqual([EGRESS_BIND_REVOKED_REASON]);
    expect(JSON.stringify(warned)).not.toContain(token);
  });

  test("a bound token reaches the engine, and nothing is warned of it", async () => {
    const { worker, token, binds, warned, launches } = attempt({
      bound: true,
    });
    await worker.runLoop();

    expect(binds).toEqual([token]);
    expect(launches.map((launch) => launch.egressReportToken)).toEqual([token]);
    expect(
      warned.filter(([event]) => event === "worker.egress_bind.failed"),
    ).toEqual([]);
  });
});
