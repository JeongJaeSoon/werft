import { describe, expect, test } from "bun:test";
import {
  type CheckpointRef,
  controlAcceptedResponseSchema,
  createSessionResponseSchema,
  getReceiptResponseSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { turns, unassignedSessions } from "@werft-ai/db";
import { launchSession } from "@werft-ai/db/testing/launches";
import type { SessionCatalog } from "@werft-ai/platform";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";
import { fakeRuntimeFor } from "@werft-ai/runtime-registry/testing";
import { and, eq } from "drizzle-orm";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import type { WorkerCheckpointPort } from "../apps/worker/src/checkpoint.ts";
import { HttpWorkerGatewayClient } from "../apps/worker/src/gateway-client.ts";
import { noWorkspace } from "../apps/worker/src/testing/no-workspace.ts";
import {
  SCRIPTED_KIND,
  startScripted,
} from "../apps/worker/src/testing/scripted-engine.ts";
import {
  inputUuid,
  WorkerHost,
  type WorkerLogger,
} from "../apps/worker/src/worker-host.ts";
import { LAST_TURN_STOPPED_LINE } from "../packages/db/src/sessions/cut-off-input.ts";
import { flowHarness } from "./flow-harness.ts";
import { until } from "./until.ts";

/**
 * Interrupt flow end to end in one process: the public API
 * takes the interrupt, PostgreSQL holds it, the Worker Gateway's own HTTP
 * routes hand it to a WorkerHost polling at production cadence, and the
 * receipt and the SSE stream show what came of it. Only the engine is fake,
 * because what a real SDK does with an interrupt is runtime-claude's to prove.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

const catalog: SessionCatalog = testCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "catalog-provider-key",
      ref: { stored: "connection:conn-1" },
    },
  },
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

const silent: WorkerLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

function result(uuid: string): EngineMessage {
  return {
    type: "result",
    subtype: "success",
    session_id: "fake-session",
    is_error: false,
    user_message_uuid: uuid,
  };
}

/** Stands in for CheckpointService: every ready preparation commits. */
function capturing(): WorkerCheckpointPort {
  // Revisions start at 0, as the gateway's pointer does.
  let revision = -1;
  return {
    restorePlan: async () => ({ mode: "new" }),
    capture: async (preparation): Promise<CheckpointRef | null> => {
      if (preparation.status !== "ready") return null;
      revision += 1;
      return {
        revision,
        manifest_ref: `manifests/${revision}.json`,
        manifest_sha256: "c".repeat(64),
      };
    },
  };
}

integration("POST /v1/sessions/{id}/interrupt end to end", () => {
  const flow = flowHarness({ prefix: "interrupt_e2e", catalog });
  const { base, call, post } = flow;

  async function receipt(id: string) {
    const response = await call(`/v1/receipts/${id}`);
    expect(response.status).toBe(200);
    return getReceiptResponseSchema.parse(await response.json());
  }

  async function turnStatus(sessionId: string, sequence: number) {
    const [row] = await flow.db
      .select({ status: turns.status })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
    return row?.status;
  }

  /** Reads the session's event stream until `match` shows up in it. */
  async function streamUntil(sessionId: string, match: string) {
    const abort = new AbortController();
    const response = await call(`/v1/sessions/${sessionId}/events`, {
      headers: { Accept: "text/event-stream" },
      signal: abort.signal,
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("no event stream body");
    return {
      seen: (async () => {
        const decoder = new TextDecoder();
        let text = "";
        while (!text.includes(match)) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += decoder.decode(chunk.value, { stream: true });
        }
        abort.abort();
        return text;
      })(),
      abort: () => abort.abort(),
    };
  }

  test("interrupts only the running turn within 5s, then the queued input runs", async () => {
    const created = await post("/v1/sessions", {
      repository_id: "sample-app",
      message: "long task",
    });
    expect(created.status).toBe(201);
    const sessionId = createSessionResponseSchema.parse(
      await created.json(),
    ).session_id;
    expect(
      (
        await post(`/v1/sessions/${sessionId}/messages`, {
          message: "follow-up",
          mode: "enqueue",
        })
      ).status,
    ).toBe(202);

    // AC4: nothing runs yet, and queued input is no interrupt target.
    const queued = await post(`/v1/sessions/${sessionId}/interrupt`, {
      target_turn_id: "1",
    });
    expect(queued.status).toBe(409);
    expect(
      ((await queued.json()) as { error: { code: string } }).error.code,
    ).toBe("TURN_NOT_STARTED");

    const partition = `interrupt-e2e-${crypto.randomUUID()}`;
    await flow.db
      .update(schema.sessions)
      .set({ partition })
      .where(eq(schema.sessions.id, sessionId));
    await flow.db
      .update(unassignedSessions)
      .set({ partition })
      .where(eq(unassignedSessions.sessionId, sessionId));
    const launch = await launchSession(flow.db, { sessionId });

    const uuid = (turn: number) =>
      inputUuid(sessionId, String(turn), String(turn));
    const steps: ScriptedStep[] = [
      { type: "await-input" },
      { type: "delay", delayMs: 60_000 },
      { type: "emit", message: result(uuid(1)) },
      { type: "await-input" },
      { type: "emit", message: result(uuid(2)) },
      { type: "await-input" },
    ];
    const runtime = fakeRuntimeFor(SCRIPTED_KIND, steps);
    const host = new WorkerHost({
      checkpoints: capturing(),
      execution: {
        bootstrapNonce: launch.nonce,
        generation: launch.generation,
        id: launch.executionId,
      },
      gateway: new HttpWorkerGatewayClient({
        baseUrl: base(),
        credential: launch.nonce,
        requestTimeoutMs: 5_000,
      }),
      logger: silent,
      runtimes: {
        launcherFor: () => ({
          start: (launch) => startScripted(runtime, launch),
        }),
      },
      // Production cadences: the heartbeat alone would take 10s to say anything.
      timeouts: {
        answerPollIntervalMs: 1_000,
        claimTimeoutMs: 5_000,
        drainTimeoutMs: 5_000,
        heartbeatIntervalMs: 10_000,
        idleTimeoutMs: 300,
        maxTurnMs: 60_000,
        nextInputRetryTimeoutMs: 60_000,
        nextInputWaitMs: 100,
        questionTimeoutMs: 5_000,
        requestTimeoutMs: 5_000,
        startupTimeoutMs: 10_000,
      },
      workspace: noWorkspace,
    });
    const loop = host.runLoop();
    await until(
      async () =>
        runtime.inputs.length === 1 &&
        (await turnStatus(sessionId, 1)) === "running"
          ? true
          : undefined,
      "turn 1 running",
    );
    const stream = await streamUntil(sessionId, '"phase":"engine_stopped"');

    // AC1 + AC2: 202 with a receipt, settled within 5s of the request.
    const asked = performance.now();
    const response = await post(`/v1/sessions/${sessionId}/interrupt`, {
      target_turn_id: "1",
    });
    expect(response.status).toBe(202);
    const { receipt_id } = controlAcceptedResponseSchema.parse(
      await response.json(),
    );
    const settled = await until(async () => {
      const current = await receipt(receipt_id);
      return current.status === "accepted" ? undefined : current;
    }, "the interrupt receipt to settle");
    const observedMs = performance.now() - asked;
    expect(observedMs).toBeLessThan(5_000);
    expect(settled.status).toBe("succeeded");
    expect(settled.operation).toBe("interrupt");
    expect(settled.result).toEqual({
      turn_id: "1",
      terminal: "interrupted",
      no_op: false,
    });
    expect(await turnStatus(sessionId, 1)).toBe("interrupted");
    const streamed = await stream.seen;
    expect(streamed).toContain('"phase":"interrupting"');
    // The effect is stored as its own event, named by the intent.
    expect(streamed.indexOf('"phase":"interrupting"')).toBeLessThan(
      streamed.indexOf('"phase":"engine_stopped"'),
    );

    // AC5: the input behind it runs on the same engine, told of the stop.
    const summary = await loop;
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "error_during_execution" },
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(runtime.inputs.map((input) => input.message)).toEqual([
      "long task",
      `${LAST_TURN_STOPPED_LINE}\n\nfollow-up`,
    ]);

    // AC3: an interrupt for a turn already over is a no-op, settled at once.
    const late = await post(`/v1/sessions/${sessionId}/interrupt`, {
      target_turn_id: "2",
    });
    expect(late.status).toBe(202);
    const noOp = await receipt(
      controlAcceptedResponseSchema.parse(await late.json()).receipt_id,
    );
    expect(noOp.status).toBe("succeeded");
    expect(noOp.result).toEqual({
      turn_id: "2",
      terminal: "completed",
      no_op: true,
    });
  }, 30_000);
});
