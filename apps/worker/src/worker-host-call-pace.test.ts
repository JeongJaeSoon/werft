import { describe, expect, test } from "bun:test";
import {
  WORKER_CALL_WINDOW_MS,
  WORKER_CALLS_PER_WINDOW,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";
import { WORKER_TIMEOUTS } from "./config.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { scriptedRuntime, startScripted } from "./testing/scripted-engine.ts";
import { waitFor } from "./testing/wait-for.ts";
import { inputUuid, WorkerHost } from "./worker-host.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const said = (text: string): EngineMessage => ({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "text", text }] },
  parent_tool_use_id: null,
  session_id: "fake-session",
});

const RESULT: EngineMessage = {
  type: "result",
  subtype: "success",
  session_id: "fake-session",
  is_error: false,
  user_message_uuid: inputUuid(SESSION_ID, "1", "msg-1"),
};

function hostOf(
  gateway: FakeWorkerGateway,
  steps: ScriptedStep[],
  answerPollIntervalMs: number,
) {
  const runtime = scriptedRuntime(steps);
  return new WorkerHost({
    checkpoints: {
      restorePlan: async () => ({ mode: "new" }),
      capture: async (preparation) =>
        preparation.status === "ready"
          ? {
              revision: 0,
              manifest_ref: "manifests/1.json",
              manifest_sha256: "c".repeat(64),
            }
          : null,
    },
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    runtimes: {
      launcherFor: () => ({
        start: (launch) => startScripted(runtime, launch),
      }),
    },
    sleep: () => Bun.sleep(2),
    timeouts: {
      ...WORKER_TIMEOUTS,
      answerPollIntervalMs,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 20,
      maxTurnMs: 60_000,
      nextInputWaitMs: 15,
      questionTimeoutMs: 1_000,
    },
    workspace: noWorkspace,
  });
}

const TURN_CALLS = [
  "nextInput",
  "appendEvents",
  "pendingControl",
  "finalize",
] as const;

/** Refuses each call its first `times` times, as the server past its pace. */
function refusing(gateway: FakeWorkerGateway, times: number) {
  const refused: string[] = [];
  for (const name of TURN_CALLS) {
    const answer = gateway[name].bind(gateway) as (
      request: never,
    ) => Promise<never>;
    let left = times;
    gateway[name] = async (request: never) => {
      if (left > 0) {
        left -= 1;
        refused.push(name);
        throw new WorkerGatewayRequestError(
          429,
          "RATE_LIMITED",
          "This session's worker is calling too often, try again later",
          true,
        );
      }
      return answer(request);
    };
  }
  return refused;
}

const textsOf = (gateway: FakeWorkerGateway) =>
  gateway.events.flatMap((event) =>
    event.event === "assistant" ? [JSON.stringify(event.data)] : [],
  );

describe("the server's pace for one worker's calls", () => {
  // The engine runs ten tool calls at once at most, and a helper's step needs
  // a model's answer before the next: a call and its result from each of ten
  // helpers every second, none close enough to share an append.
  test("the busiest session calls no more than a tenth of it", async () => {
    const perSecond = 20;
    const gateway = new FakeWorkerGateway();
    gateway.enqueue("ten helpers at once");
    const began = performance.now();
    await hostOf(
      gateway,
      [
        { type: "await-input" },
        ...Array.from({ length: 2 * perSecond }, (_, step) => [
          { type: "delay", delayMs: 1_000 / perSecond } as const,
          { type: "emit", message: said(`step ${step}`) } as const,
        ]).flat(),
        { type: "emit", message: RESULT },
        { type: "await-input" },
      ],
      WORKER_TIMEOUTS.answerPollIntervalMs,
    ).runLoop();
    const counted = gateway.calls.filter((call) => call !== "heartbeat").length;
    const perWindow =
      (counted * WORKER_CALL_WINDOW_MS) / (performance.now() - began);

    expect(textsOf(gateway)).toHaveLength(2 * perSecond);
    expect(counted).toBeGreaterThan(2 * perSecond);
    expect(perWindow * 10).toBeLessThan(WORKER_CALLS_PER_WINDOW);
  });

  test("calls refused past it come late, and no event or turn's end is lost or out of order", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.enqueue("a turn held back");
    const refused = refusing(gateway, 3);
    const texts = Array.from({ length: 80 }, (_, at) => `part ${at}`);
    const summary = await hostOf(
      gateway,
      [
        { type: "await-input" },
        ...texts.map(
          (text) => ({ type: "emit", message: said(text) }) as const,
        ),
        { type: "emit", message: RESULT },
        { type: "await-input" },
      ],
      2,
    ).runLoop();

    expect(new Set(refused)).toEqual(new Set(TURN_CALLS));
    // Each in its place, once.
    expect(
      textsOf(gateway).map((text, at) => text.includes(`"${texts[at]}"`)),
    ).toEqual(texts.map(() => true));
    expect(gateway.finalized.map((end) => end.terminal.status)).toEqual([
      "completed",
    ]);
    expect(summary.outcome).toBe("idle");
  });

  test("a stop asked while calls are refused still ends the turn", async () => {
    const gateway = new FakeWorkerGateway();
    gateway.enqueue("a turn a person stops");
    const host = hostOf(
      gateway,
      [
        { type: "await-input" },
        { type: "emit", message: said("working") },
        { type: "delay", delayMs: 60_000 },
        { type: "emit", message: RESULT },
      ],
      2,
    );
    const ended = host.runLoop();
    await waitFor(() => textsOf(gateway).length === 1, "the turn to run");
    const refused = refusing(gateway, 3);
    gateway.interrupt("1");
    await ended;

    expect(refused.filter((name) => name === "pendingControl")).toHaveLength(3);
    expect(gateway.finalized.map((end) => end.terminal.status)).toEqual([
      "interrupted",
    ]);
  });
});
