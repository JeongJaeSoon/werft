import { describe, expect, test } from "bun:test";
import type { AgentRun } from "@werft-ai/runtime-core";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";

import type { WorkerTimeouts } from "./config.ts";
import type { EventPublisher } from "./event-publisher.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { scriptedRuntime, startScripted } from "./testing/scripted-engine.ts";
import { committedOn, resultMessage } from "./testing/sdk-messages.ts";
import { waitFor } from "./testing/wait-for.ts";
import {
  type RuntimeRegistry,
  WorkerHost,
  type WorkerLogger,
} from "./worker-host.ts";
import type { Settlement, Stop } from "./worker-host-types.ts";
import { WakeupNotices } from "./worker-host-wakeups.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const silent: WorkerLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 1_000,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 200,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

/** The run's own record of the wakeup the engine's main thread has pending. */
type EngineWakeups = {
  record(response: unknown): boolean;
  answerBegan(now: number): void;
};

function wakeupsOf(run: AgentRun): EngineWakeups {
  const wakeups = (run as unknown as { wakeups?: EngineWakeups }).wakeups;
  if (wakeups === undefined) throw new Error("the run keeps no wakeups");
  return wakeups;
}

/**
 * Sets the given wakeup as each input is sent, in order, as the engine's
 * ScheduleWakeup result would; none past them. The scripted engine does not
 * tell the run when it begins an answer of its own, so the first event of
 * each such answer, an `init` (`TurnLedger.onUnpromptedStart`), tells it
 * here.
 */
function settingOnSend(...times: number[]) {
  return (run: AgentRun): AgentRun =>
    new Proxy(run, {
      get(target, key, receiver) {
        if (key === "send") {
          return async (...args: Parameters<AgentRun["send"]>) => {
            const at = times.shift();
            if (at !== undefined)
              wakeupsOf(target).record({ scheduledFor: at });
            return target.send(...args);
          };
        }
        if (key === "events") {
          return async function* () {
            for await (const event of target.events()) {
              if (
                event.type === "public" &&
                event.event.event === "system" &&
                event.event.data.subtype === "init"
              ) {
                wakeupsOf(target).answerBegan(Date.now());
              }
              yield event;
            }
          };
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
}

function harness(
  steps: ScriptedStep[],
  overrides: {
    timeouts?: Partial<WorkerTimeouts>;
    wrapRun?: (run: AgentRun) => AgentRun;
  } = {},
) {
  const gateway = new FakeWorkerGateway();
  const runtime = scriptedRuntime(steps);
  const runtimes: RuntimeRegistry = {
    launcherFor: () => ({
      start: (launch) => {
        const run = startScripted(runtime, launch);
        return overrides.wrapRun?.(run) ?? run;
      },
    }),
  };
  const host = new WorkerHost({
    checkpoints: committedOn(gateway),
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: silent,
    runtimes,
    timeouts: { ...timeouts, ...overrides.timeouts },
    workspace: noWorkspace,
  });
  return { gateway, host, runtime };
}

/** The wakeup notices the session's stream got, in order. */
function noticesOf(gateway: FakeWorkerGateway): unknown[] {
  return gateway.events
    .filter(
      (event) =>
        event.event === "system" &&
        typeof event.data.subtype === "string" &&
        event.data.subtype.startsWith("wakeup_"),
    )
    .map((event) => event.data);
}

function reply(text: string): EngineMessage {
  return {
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
    parent_tool_use_id: null,
  };
}

const namelessResult: EngineMessage = {
  ...resultMessage(SESSION_ID, 1),
  user_message_uuid: null,
};

/** The engine wakes with no input sent and answers `text`. */
function wokenAnswer(text: string): ScriptedStep[] {
  return [
    { type: "emit", message: { type: "system", subtype: "init" } },
    { type: "emit", message: reply(text) },
    { type: "emit", message: namelessResult },
  ];
}

const iso = (at: number) => new Date(at).toISOString();

describe("an idle worker beside a wait of its session", () => {
  const ONE_TURN: ScriptedStep[] = [
    { type: "await-input" },
    { type: "emit", message: resultMessage(SESSION_ID, 1) },
    { type: "await-input" },
  ];
  const inAnHour = () => iso(Date.now() + 3_600_000);

  /** A worker whose one turn ended, held far past its idle time of 60 ms. */
  async function held() {
    const { gateway, host } = harness(ONE_TURN);
    gateway.holdUntil = inAnHour();
    gateway.enqueue("fix it, then wait for CI");
    let ended = false;
    const loop = host.runLoop().finally(() => {
      ended = true;
    });
    await waitFor(() => gateway.finalized.length === 1, "turn 1 finalized");
    await Bun.sleep(300);
    expect(ended).toBe(false);
    return { gateway, loop };
  }

  test("stays past its idle time while the wait is open, and goes once it is not", async () => {
    const { gateway, loop } = await held();
    gateway.holdUntil = undefined;
    expect((await loop).outcome).toBe("idle");
  });

  test("goes at once when a session waits for its seat, though the wait is still open", async () => {
    const { gateway, loop } = await held();
    gateway.askBackgroundStop();
    expect((await loop).outcome).toBe("idle");
    expect(gateway.holdUntil).toBeDefined();
  });
});

describe("WorkerHost wakeup notices", () => {
  test("a wakeup that fires is told set, then fired right before the answer it woke, and nothing at the idle exit", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "delay", delayMs: 20 },
        ...wokenAnswer("checked again"),
        { type: "await-input" },
      ],
      { wrapRun: settingOnSend(at) },
    );
    gateway.enqueue("check back on it");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      { type: "system", subtype: "wakeup_fired", at: iso(at) },
    ]);
    // Ahead of the answer's first event, which began it.
    const kinds = gateway.events.map((event) => [
      event.event,
      event.event === "system" ? event.data.subtype : null,
    ]);
    const fired = kinds.findIndex(([, subtype]) => subtype === "wakeup_fired");
    expect(kinds.slice(fired + 1, fired + 3)).toEqual([
      ["system", "init"],
      ["assistant", null],
    ]);
  });

  test("a wakeup still pending at an idle exit is told dropped once, for the idle exit", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { wrapRun: settingOnSend(at) },
    );
    gateway.enqueue("check back on it");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "idle_exit",
        at: iso(at),
      },
    ]);
  });

  test("a wakeup still pending when a drain is asked of an idle worker is told dropped for the drain", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { timeouts: { idleTimeoutMs: 60_000 }, wrapRun: settingOnSend(at) },
    );
    gateway.enqueue("check back on it");
    const loop = host.runLoop();
    await waitFor(() => gateway.finalized.length === 1, "turn 1 finalized");

    host.drain("received SIGTERM");
    const summary = await loop;

    expect(summary.outcome).toBe("drained");
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "drained",
        at: iso(at),
      },
    ]);
  });

  test("an engine that sets the same time again is told once, and a new time is told again; only the last is dropped", async () => {
    const first = Date.now() - 2_000;
    const second = Date.now() - 1_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 3) },
        { type: "await-input" },
      ],
      { wrapRun: settingOnSend(first, first, second) },
    );
    gateway.enqueue("one");
    gateway.enqueue("two");
    gateway.enqueue("three");

    await host.runLoop();

    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(first) },
      { type: "system", subtype: "wakeup_set", at: iso(second) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "idle_exit",
        at: iso(second),
      },
    ]);
  });

  test("with no wakeup pending, an idle exit and a drain tell nothing", async () => {
    const steps: ScriptedStep[] = [
      { type: "await-input" },
      { type: "emit", message: resultMessage(SESSION_ID, 1) },
      { type: "await-input" },
    ];
    const idle = harness(steps);
    idle.gateway.enqueue("one");
    expect((await idle.host.runLoop()).outcome).toBe("idle");

    const drained = harness(steps, { timeouts: { idleTimeoutMs: 60_000 } });
    drained.gateway.enqueue("one");
    const loop = drained.host.runLoop();
    await waitFor(
      () => drained.gateway.finalized.length === 1,
      "turn 1 finalized",
    );
    drained.host.drain("received SIGTERM");
    expect((await loop).outcome).toBe("drained");

    expect(noticesOf(idle.gateway)).toEqual([]);
    expect(noticesOf(drained.gateway)).toEqual([]);
  });

  test("a wakeup pending when the attempt fails is told dropped for the failure", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host } = harness(
      // The engine's stream ends after the turn.
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
      ],
      { wrapRun: settingOnSend(at) },
    );
    gateway.enqueue("check back on it");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("failed");
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "failed",
        at: iso(at),
      },
    ]);
  });

  test("a wakeup pending when the session is paused is told dropped before the release, after which nothing lands", async () => {
    const at = Date.now() + 60_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      {
        timeouts: { heartbeatIntervalMs: 5, idleTimeoutMs: 60_000 },
        wrapRun: settingOnSend(at),
      },
    );
    gateway.enqueue("check back on it");
    const loop = host.runLoop();
    await waitFor(() => gateway.finalized.length === 1, "turn 1 finalized");

    gateway.control = {
      control_id: crypto.randomUUID(),
      kind: "pause",
      target_turn_id: null,
      issued_at: new Date().toISOString(),
    };
    const summary = await loop;

    expect(summary.outcome).toBe("paused");
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "paused",
        at: iso(at),
      },
    ]);
    expect(gateway.calls.lastIndexOf("appendEvents")).toBeLessThan(
      gateway.calls.indexOf("release"),
    );
  });
});

/** The engine takes the interrupt and ends the turn it was in as aborted. */
function stopTaken(run: AgentRun): AgentRun {
  return new Proxy(run, {
    get(target, key, receiver) {
      if (key === "interrupt") return async () => ({ stillQueued: [] });
      const value = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function abortedResult(turn: number): EngineMessage {
  return {
    ...resultMessage(SESSION_ID, turn),
    subtype: "error_during_execution",
    is_error: true,
    terminal_reason: "aborted_streaming",
  };
}

describe("WorkerHost wakeups a stop or the budget ends", () => {
  test("a wakeup that fires after a turn a person stopped is told dropped for the stop, once, and never fired", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "delay", delayMs: 300 },
        { type: "emit", message: abortedResult(1) },
        { type: "delay", delayMs: 20 },
        ...wokenAnswer("checked again"),
        { type: "await-input" },
      ],
      { wrapRun: (run) => stopTaken(settingOnSend(at)(run)) },
    );
    gateway.enqueue("check back on it");
    const loop = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "turn 1 delivered");
    gateway.interrupt("1");

    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(summary.turns).toEqual([
      { turnId: "1", status: "interrupted", reason: "error_during_execution" },
    ]);
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "turn_stopped",
        at: iso(at),
      },
    ]);
  });

  test("the next input after a wakeup the stop dropped tells the engine it did not run, once", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "delay", delayMs: 300 },
        { type: "emit", message: abortedResult(1) },
        { type: "delay", delayMs: 20 },
        ...wokenAnswer("checked again"),
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 3) },
        { type: "await-input" },
      ],
      {
        timeouts: { idleTimeoutMs: 1_000 },
        wrapRun: (run) => stopTaken(settingOnSend(at)(run)),
      },
    );
    gateway.enqueue("check back on it");
    const loop = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "turn 1 delivered");
    gateway.interrupt("1");
    await waitFor(() => noticesOf(gateway).length === 2, "the drop told");
    gateway.enqueue("what did you find?");
    gateway.enqueue("and now?");

    await loop;

    expect(runtime.inputs.map((input) => input.message)).toEqual([
      "check back on it",
      `The wakeup you set for ${iso(at)} did not run: the turn before it was stopped. Set it again if you still need it.\n\nwhat did you find?`,
      "and now?",
    ]);
  });

  test("a turn that completes after the stopped one lets the wakeup fire", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host, runtime } = harness(
      [
        { type: "await-input" },
        { type: "delay", delayMs: 300 },
        { type: "emit", message: abortedResult(1) },
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 2) },
        { type: "delay", delayMs: 20 },
        ...wokenAnswer("checked again"),
        { type: "await-input" },
      ],
      { wrapRun: (run) => stopTaken(settingOnSend(at)(run)) },
    );
    gateway.enqueue("check back on it");
    gateway.enqueue("and this");
    const loop = host.runLoop();
    await waitFor(() => runtime.inputs.length === 1, "turn 1 delivered");
    gateway.interrupt("1");

    const summary = await loop;

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "interrupted",
      "completed",
    ]);
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      { type: "system", subtype: "wakeup_fired", at: iso(at) },
    ]);
  });

  test("a wakeup pending when the session's budget is spent is told dropped for the budget, once", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { timeouts: { idleTimeoutMs: 60_000 }, wrapRun: settingOnSend(at) },
    );
    gateway.enqueue("check back on it");
    const loop = host.runLoop();
    await waitFor(() => gateway.finalized.length === 1, "turn 1 finalized");

    gateway.overBudget = true;
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "budget",
        at: iso(at),
      },
    ]);
  });

  test("a wakeup pending when the gateway hands the attempt no more input is told dropped for the drain", async () => {
    const at = Date.now() - 1_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { timeouts: { idleTimeoutMs: 60_000 }, wrapRun: settingOnSend(at) },
    );
    gateway.enqueue("check back on it");
    const loop = host.runLoop();
    await waitFor(() => gateway.finalized.length === 1, "turn 1 finalized");

    gateway.requestDrain();
    await loop;

    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "drained",
        at: iso(at),
      },
    ]);
  });
});

describe("WorkerHost idle with a wakeup pending", () => {
  test("a wakeup not due yet keeps the worker past its idle time until it fires, and the worker goes after its answer", async () => {
    const started = performance.now();
    const at = Date.now() + 400;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "delay", delayMs: 450 },
        ...wokenAnswer("checked again"),
        { type: "await-input" },
      ],
      {
        // The engine begins its answer within the poll past the wakeup's time.
        timeouts: { idleTimeoutMs: 60, nextInputWaitMs: 150 },
        wrapRun: settingOnSend(at),
      },
    );
    gateway.enqueue("check back in a bit");

    const summary = await host.runLoop();

    expect(summary.outcome).toBe("idle");
    expect(performance.now() - started).toBeGreaterThanOrEqual(400);
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      { type: "system", subtype: "wakeup_fired", at: iso(at) },
    ]);
  });

  test("a person waiting for the slot does not wait for the wakeup: it is told dropped for the idle exit", async () => {
    const at = Date.now() + 60_000;
    const { gateway, host } = harness(
      [
        { type: "await-input" },
        { type: "emit", message: resultMessage(SESSION_ID, 1) },
        { type: "await-input" },
      ],
      { timeouts: { idleTimeoutMs: 60 }, wrapRun: settingOnSend(at) },
    );
    gateway.enqueue("check back in a minute");
    const loop = host.runLoop();
    await waitFor(() => gateway.finalized.length === 1, "turn 1 finalized");

    gateway.askBackgroundStop();
    const summary = await loop;

    expect(summary.outcome).toBe("idle");
    expect(noticesOf(gateway)).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(at) },
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "idle_exit",
        at: iso(at),
      },
    ]);
  });
});

/** A run whose pending wakeups the test sets. */
function fakeRun(times: number[]): AgentRun {
  return { pendingWakeups: () => times } as unknown as AgentRun;
}

function noticesAt(now: number) {
  const published: unknown[] = [];
  const publisher = {
    publish: (events: Array<{ data: unknown }>) => {
      published.push(...events.map((event) => event.data));
    },
  } as unknown as EventPublisher;
  const notices = new WakeupNotices(
    () => publisher,
    () => new Date(now),
  );
  return { notices, published };
}

const settled = (status: Settlement["status"], reason: string | null) =>
  ({ status, reason, result: null }) as Settlement;
const ANY_EVENT = { type: "model.activity" } as never;
const IDLE = { idleTimeoutMs: 60, nextInputWaitMs: 10 };
const NOW = Date.parse("2027-01-15T08:00:00.000Z");

const said = (text: string, parent: string | null = null) =>
  ({
    type: "public",
    event: {
      event: "assistant",
      data: { type: "assistant", text, parent_tool_use_id: parent },
    },
  }) as never;
const called = (name: string) =>
  ({
    type: "public",
    event: {
      event: "assistant",
      data: { type: "assistant", tool_call: { id: "t1", name, input: {} } },
    },
  }) as never;
const answerEnded = { type: "turn.ended", turn: {} } as never;

/** Each answer is one wakeup firing, then what it says, then its end. */
function wokenAnswers(
  notices: WakeupNotices,
  answers: Array<Array<"person" | ReturnType<typeof said>>>,
): AgentRun {
  const times: number[] = [];
  const run = fakeRun(times);
  answers.forEach((events, index) => {
    if (events[0] === "person") {
      notices.observe(run, ANY_EVENT, true);
      return;
    }
    times.splice(0, times.length, NOW - 100 + index);
    notices.observe(run, ANY_EVENT, false);
    times.length = 0;
    for (const event of events) notices.observe(run, event as never, false);
    notices.observe(run, answerEnded, false);
  });
  // The last answer sets the next wakeup.
  times.push(NOW + 60_000);
  notices.observe(run, ANY_EVENT, false);
  return run;
}

describe("WakeupNotices woken three times the same", () => {
  test.each([
    [
      "the same words and call",
      [said("nothing new yet"), called("ScheduleWakeup")],
      [said("nothing new yet"), called("ScheduleWakeup")],
    ],
    // A subagent's words are not the answer's.
    [
      "the same words beside a subagent's",
      [said("a")],
      [said("a"), said("x", "t9")],
    ],
  ] as Array<[string, ReturnType<typeof said>[], ReturnType<typeof said>[]]>)(
    "three woken answers that read the same (%s) end the stay, and the idle exit says why",
    (_name, first, second) => {
      const { notices, published } = noticesAt(NOW);
      const run = wokenAnswers(notices, [first, second, first]);

      expect(notices.idledOut(run, 60, IDLE)).toBe(true);
      notices.ended(run, { kind: "idle", reason: "test" });
      expect(published.at(-1)).toEqual({
        type: "system",
        subtype: "wakeup_dropped",
        reason: "repeated",
        at: iso(NOW + 60_000),
      });
    },
  );

  test.each([
    ["two the same and one not", [[said("a")], [said("a")], [said("b")]]],
    ["two the same", [[said("a")], [said("a")]]],
    [
      "a person's turn among them",
      [[said("a")], [said("a")], ["person"], [said("a")]],
    ],
    [
      "different tool calls",
      [[called("Bash")], [called("Bash")], [called("Read")]],
    ],
  ] as Array<[string, Array<Array<"person" | ReturnType<typeof said>>>]>)(
    "%s keep the stay",
    (_name, answers) => {
      const { notices, published } = noticesAt(NOW);
      const run = wokenAnswers(notices, answers);

      expect(notices.idledOut(run, 60, IDLE)).toBe(false);
      notices.ended(run, { kind: "idle", reason: "test" });
      expect(published.at(-1)).toMatchObject({ reason: "idle_exit" });
    },
  );
});

describe("WakeupNotices", () => {
  test("an idle worker past its idle time stays for a wakeup until one poll past the wakeup's time", () => {
    const { notices } = noticesAt(NOW);
    expect(notices.idledOut(fakeRun([]), 59, IDLE)).toBe(false);
    expect(notices.idledOut(fakeRun([]), 60, IDLE)).toBe(true);
    expect(notices.idledOut(fakeRun([NOW - 10]), 60, IDLE)).toBe(true);
    expect(notices.idledOut(fakeRun([NOW - 9]), 60, IDLE)).toBe(false);
    expect(notices.idledOut(fakeRun([NOW + 60_000]), 60, IDLE)).toBe(false);
  });

  test("a wait keeps an idle worker thirty minutes past its idle time at most, and none keeps it two", () => {
    const { notices } = noticesAt(NOW);
    const at = (minutes: number, seconds: number) =>
      (minutes * 60 + seconds) * 1000;
    const idle = { idleTimeoutMs: at(2, 0), nextInputWaitMs: 10 };
    const idledOut = (
      idleFor: number,
      until?: number,
      wakeups: number[] = [],
    ) =>
      notices.idledOut(
        fakeRun(wakeups),
        idleFor,
        idle,
        until === undefined ? {} : { hold_until: iso(until) },
      );
    const nextWeek = NOW + 7 * 86_400_000;
    expect(idledOut(at(1, 59))).toBe(false);
    expect(idledOut(at(2, 0))).toBe(true);
    expect(idledOut(at(31, 59), nextWeek)).toBe(false);
    expect(idledOut(at(32, 0), nextWeek)).toBe(true);
    expect(idledOut(at(32, 1), nextWeek)).toBe(true);
    // A wait that ends sooner holds it no longer than that.
    expect(idledOut(at(3, 0), NOW + 1)).toBe(false);
    expect(idledOut(at(3, 0), NOW)).toBe(true);
    // A wakeup due later than the wait's hold goes on holding it.
    expect(idledOut(at(33, 0), nextWeek, [NOW + 60_000])).toBe(false);
  });

  test("a wait does not keep a worker whose woken answers come back the same", () => {
    const { notices } = noticesAt(NOW);
    const run = wokenAnswers(notices, [[said("a")], [said("a")], [said("a")]]);
    const hold_until = iso(NOW + 60_000);
    expect(notices.idledOut(run, 60, IDLE, { hold_until })).toBe(true);
  });

  test("a person waiting for the slot gets it at once, whatever holds the worker", () => {
    const { notices } = noticesAt(NOW);
    const next = {
      stop_background: true,
      hold_until: iso(NOW + 60_000),
    } as const;
    expect(notices.idledOut(fakeRun([NOW + 60_000]), 0, IDLE, next)).toBe(true);
  });

  test("a worker told to go without what it cannot save goes, whatever holds it", () => {
    const { notices } = noticesAt(NOW);
    const next = {
      leave_unsaved: true,
      hold_until: iso(NOW + 60_000),
    } as const;
    expect(notices.idledOut(fakeRun([NOW + 60_000]), 0, IDLE, next)).toBe(true);
  });

  test.each<[string, unknown, number[], unknown[]]>([
    ["committed", "committed", [NOW + 60_000], []],
    [
      "withdrawn",
      "withdrawn",
      [NOW + 60_000],
      [{ type: "system", subtype: "wakeup_set", at: iso(NOW + 60_000) }],
    ],
    // It fired while the release was out: nothing is pending to set again.
    ["withdrawn after the wakeup went", "withdrawn", [], []],
  ])(
    "a pause %s tells the wakeup dropped first",
    async (_name, answer, after, then) => {
      const { notices, published } = noticesAt(NOW);
      const times = [NOW + 60_000];
      const run = fakeRun(times);
      const released = await notices.pausing(run, async () => {
        expect(published).toEqual([
          {
            type: "system",
            subtype: "wakeup_dropped",
            reason: "paused",
            at: iso(NOW + 60_000),
          },
        ]);
        times.splice(0, times.length, ...after);
        return answer;
      });

      expect(released).toBe(answer);
      expect(published.slice(1)).toEqual(then);
    },
  );

  test.each<[string, { reason?: string; draining?: boolean }, string | null]>([
    [
      "the budget spent",
      { reason: "BUDGET_EXCEEDED", draining: true },
      "budget",
    ],
    ["a drain", { draining: true }, "drained"],
    ["more input to come", { draining: false }, null],
  ])(
    "a poll out of input for %s stops idle and tells the wakeup dropped for it",
    (_name, next, reason) => {
      const { notices, published } = noticesAt(NOW);
      const stop = notices.outOfInput(fakeRun([NOW + 60_000]), next as never);

      expect(stop?.kind).toBe(reason === null ? undefined : "idle");
      expect(published).toEqual(
        reason === null
          ? []
          : [
              {
                type: "system",
                subtype: "wakeup_dropped",
                reason,
                at: iso(NOW + 60_000),
              },
            ],
      );
    },
  );

  test("a pause with nothing pending, or only a wakeup told already, tells nothing", async () => {
    const { notices, published } = noticesAt(NOW);
    const run = fakeRun([NOW + 60_000]);
    notices.drop(run, "budget");
    await notices.pausing(run, async () => "withdrawn");
    await notices.pausing(fakeRun([]), async () => "withdrawn");
    expect(published).toEqual([
      {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "budget",
        at: iso(NOW + 60_000),
      },
    ]);
  });

  test("a wakeup gone at its time is fired, the boundary included; one gone before it, or during a turn, is told nothing", () => {
    const due = noticesAt(NOW);
    const times = [NOW];
    const run = fakeRun(times);
    due.notices.observe(run, ANY_EVENT, false);
    times.length = 0;
    due.notices.observe(run, ANY_EVENT, false);
    expect(due.published).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(NOW) },
      { type: "system", subtype: "wakeup_fired", at: iso(NOW) },
    ]);

    const early = noticesAt(NOW);
    const later = [NOW + 1];
    early.notices.observe(fakeRun(later), ANY_EVENT, false);
    later.length = 0;
    early.notices.observe(fakeRun(later), ANY_EVENT, false);
    expect(early.published).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(NOW + 1) },
    ]);

    const inTurn = noticesAt(NOW);
    const pending = [NOW - 1];
    inTurn.notices.observe(fakeRun(pending), ANY_EVENT, true);
    pending.length = 0;
    inTurn.notices.observe(fakeRun(pending), ANY_EVENT, true);
    expect(inTurn.published).toEqual([
      { type: "system", subtype: "wakeup_set", at: iso(NOW - 1) },
    ]);
  });

  test.each<[string, Settlement, string]>([
    ["completed", settled("completed", null), "wakeup_fired"],
    ["interrupted", settled("interrupted", "x"), "wakeup_dropped"],
    [
      "emergency stopped",
      settled("failed", "emergency_stopped"),
      "wakeup_dropped",
    ],
    [
      "failed otherwise",
      settled("failed", "error_during_execution"),
      "wakeup_fired",
    ],
    ["unknown", settled("outcome_unknown", null), "wakeup_fired"],
  ])("a wakeup due after a turn that ended %s", (_name, last, told) => {
    const { notices, published } = noticesAt(NOW);
    notices.settled(last);
    const times = [NOW - 1];
    const run = fakeRun(times);
    notices.observe(run, ANY_EVENT, false);
    times.length = 0;
    notices.observe(run, ANY_EVENT, false);
    notices.observe(run, ANY_EVENT, false);
    expect(published.slice(1)).toEqual([
      {
        type: "system",
        subtype: told,
        ...(told === "wakeup_dropped" ? { reason: "turn_stopped" } : {}),
        at: iso(NOW - 1),
      },
    ]);
  });

  // Idle exit, drain and failure are told in the host tests above.
  test.each<[string, Stop["kind"], Settlement | undefined, string | null]>([
    [
      "a drain after a parked turn",
      "drain",
      settled("interrupted", "input_wait_parked"),
      "parked",
    ],
    ["a lost lease", "lost", undefined, null],
    // Told before its release (`pausing`).
    ["a pause", "paused", undefined, null],
  ])("at the end of %s", (_name, kind, last, reason) => {
    const { notices, published } = noticesAt(NOW);
    if (last !== undefined) notices.settled(last);
    const run = fakeRun([NOW + 60_000]);
    notices.ended(run, { kind, reason: "test" });
    notices.ended(run, { kind, reason: "test" });
    expect(published).toEqual(
      reason === null
        ? []
        : [
            {
              type: "system",
              subtype: "wakeup_dropped",
              reason,
              at: iso(NOW + 60_000),
            },
          ],
    );
  });
});
