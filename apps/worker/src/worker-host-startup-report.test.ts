import { describe, expect, test } from "bun:test";
import type {
  StartupReportRequest,
  StartupReportResponse,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import type { ScriptedStep } from "@werft-ai/runtime-core/testing";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { scriptedRuntime, startScripted } from "./testing/scripted-engine.ts";
import { committedOn, resultMessage } from "./testing/sdk-messages.ts";
import { waitFor } from "./testing/wait-for.ts";
import { WorkerHost, type WorkerLogger } from "./worker-host.ts";
import type { WorkspacePreparer } from "./workspace.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 5,
  idleTimeoutMs: 80,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const RESTORE = {
  revision: 4,
  manifest_ref: "checkpoints/4.json",
  manifest_sha256: "a".repeat(64),
};

/** A gateway with the `/startup` route; the shared fake is one without it. */
class StartupGateway extends FakeWorkerGateway {
  readonly startups: StartupReportRequest[] = [];
  startupFailure: Error | undefined;
  /** While set, the report is sent but not answered. */
  startupHeld: Promise<void> | undefined;
  async startup(request: StartupReportRequest): Promise<StartupReportResponse> {
    this.calls.push("startup");
    this.startups.push(request);
    await this.startupHeld;
    if (this.startupFailure) throw this.startupFailure;
    return { recorded: true };
  }
}

// Answers as the real preparer does: a claimed checkpoint is a restore.
const restoringWorkspace: WorkspacePreparer = {
  ...noWorkspace,
  prepare: async ({ restore }) => (restore === null ? "clone" : "restore"),
};

function harness(
  gateway: FakeWorkerGateway,
  options: { checkpoints?: WorkerCheckpointPort } = {},
) {
  const steps: ScriptedStep[] = [
    { type: "await-input" },
    { type: "emit", message: resultMessage(SESSION_ID, 1) },
    { type: "await-input" },
  ];
  const runtime = scriptedRuntime(steps);
  const log: Array<{ event: string; fields: unknown }> = [];
  const logger: WorkerLogger = {
    info: (event, fields) => log.push({ event, fields }),
    warn: (event, fields) => log.push({ event, fields }),
    error: (event, fields) => log.push({ event, fields }),
  };
  const startedFrom: string[] = [];
  const host = new WorkerHost({
    prepared: {
      start: (id) => void startedFrom.push(id),
      attached: () => {},
    },
    checkpoints: options.checkpoints ?? committedOn(gateway),
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger,
    runtimes: {
      launcherFor: () => ({
        start: (launch) => startScripted(runtime, launch),
      }),
    },
    timeouts,
    workspace: restoringWorkspace,
  });
  return { host, log, startedFrom };
}

async function oneTurn(
  gateway: FakeWorkerGateway,
  options: { checkpoints?: WorkerCheckpointPort } = {},
) {
  const { host, log, startedFrom } = harness(gateway, options);
  gateway.enqueue("hello");
  const loop = host.runLoop();
  await waitFor(() => gateway.finalized.length === 1, "the first turn");
  host.drain("received SIGTERM");
  const summary = await loop;
  return { log, startedFrom, summary };
}

describe("WorkerHost startup report", () => {
  test("a fresh claim reports its start kind and phase times once, under its own scope", async () => {
    const gateway = new StartupGateway();
    const { startedFrom } = await oneTurn(gateway);

    expect(startedFrom).toEqual(["fake-repository"]);
    expect(gateway.startups).toHaveLength(1);
    const [report] = gateway.startups;
    expect(report?.start_kind).toBe("clone");
    expect(report?.session_id).toBe(SESSION_ID);
    expect(report?.turn_id).toBeNull();
    for (const ms of [report?.workspace_ms, report?.engine_ms]) {
      expect(Number.isInteger(ms)).toBe(true);
      expect(ms).toBeGreaterThanOrEqual(0);
    }
    // Sent once the engine answered: after the claim, before the first turn ends.
    expect(gateway.calls.indexOf("startup")).toBeLessThan(
      gateway.calls.indexOf("finalize"),
    );
  });

  test("a claim with a checkpoint reports a restore", async () => {
    const gateway = new StartupGateway({ restore: RESTORE });
    gateway.checkpointRevision = RESTORE.revision;
    const { startedFrom } = await oneTurn(gateway, {
      checkpoints: {
        ...committedOn(gateway),
        restorePlan: async () => ({
          mode: "resume",
          resume: "fake-session",
          restoredRevision: RESTORE.revision,
        }),
      },
    });

    expect(startedFrom).toEqual(["fake-repository"]);
    expect(gateway.startups.map((report) => report.start_kind)).toEqual([
      "restore",
    ]);
  });

  test("a volume taken as it is reports a reuse, not a restore", async () => {
    const gateway = new StartupGateway({ restore: RESTORE });
    gateway.checkpointRevision = RESTORE.revision;
    const { startedFrom } = await oneTurn(gateway, {
      checkpoints: {
        ...committedOn(gateway),
        restorePlan: async () => ({
          mode: "resume",
          resume: "fake-session",
          reusedVolume: true,
          restoredRevision: RESTORE.revision,
        }),
      },
    });

    // What the session installed is there still.
    expect(startedFrom).toEqual([]);
    expect(gateway.startups.map((report) => report.start_kind)).toEqual([
      "reuse",
    ]);
  });

  test("a gateway older than the route (404) only loses the figure: the turn still runs", async () => {
    const gateway = new StartupGateway();
    gateway.startupFailure = new WorkerGatewayRequestError(
      404,
      "NOT_FOUND",
      "Not found",
      false,
    );
    const { log, summary } = await oneTurn(gateway);

    expect(gateway.startups).toHaveLength(1);
    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
    expect(
      log.filter((line) => line.event === "worker.startup.not_reported"),
    ).toHaveLength(1);
  });

  test("a report the gateway has not answered yet does not hold the first turn", async () => {
    const gateway = new StartupGateway();
    let answer = () => {};
    gateway.startupHeld = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { host } = harness(gateway);
    gateway.enqueue("hello");
    const loop = host.runLoop();
    try {
      await waitFor(() => gateway.finalized.length === 1, "the first turn");
      expect(gateway.startups).toHaveLength(1);
    } finally {
      answer();
      host.drain("received SIGTERM");
    }
    const summary = await loop;
    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
  });

  test("a gateway with no such call (as an older worker's port) is sent nothing and the turn runs", async () => {
    const gateway = new FakeWorkerGateway();
    const { summary } = await oneTurn(gateway);

    expect(gateway.calls).not.toContain("startup");
    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
  });
});
