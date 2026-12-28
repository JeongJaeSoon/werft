import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERSATION_RUNTIME_STALE_MS,
  type ConversationRuntimeTurn,
  type ConversationTurnResult,
  conversationRuntimeTurnSchema,
  conversationTurnIdSchema,
  WORKER_HEARTBEAT_INTERVAL_MS,
} from "@werft-ai/contracts";
import {
  type AgentRun,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { createConsoleLogger } from "../console-logger.ts";
import { fakePermitRelay } from "../testing/fake-permit-relay.ts";
import {
  ConversationHost,
  PERMANENT_POLL_EXIT_DELAY_MS,
  STOP_GRACE_SECONDS,
} from "./conversation-host.ts";
import { exitCodeOf, healthy } from "./main.ts";
import { TopicDirectories } from "./topic-directories.ts";
import { TopicSessions } from "./topic-sessions.ts";
import type { ConversationTurnRunner } from "./turn-runner.ts";
import type { ConversationTurnSource } from "./turn-source.ts";

const INPUT = "the input text that stays out of the log";
const ANSWER = "the answer text that stays out of the log";
const TOKEN = `wec_${crypto.randomUUID()}`;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conversation-host-"));
});
afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

function turnOf(leaseMs = 150_000): ConversationRuntimeTurn {
  return conversationRuntimeTurnSchema.parse({
    turn_id: crypto.randomUUID(),
    lease_id: crypto.randomUUID(),
    lease_expires_at: new Date(Date.now() + leaseMs).toISOString(),
    scope: {
      workspace_id: crypto.randomUUID(),
      agent_id: crypto.randomUUID(),
      conversation_id: crypto.randomUUID(),
      topic_id: crypto.randomUUID(),
    },
    model: "claude-haiku-5",
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "egress_token", token: TOKEN },
    },
    call: { max_tokens: 1_024 },
    input: { id: crypto.randomUUID(), text: INPUT },
    fresh_input: { id: crypto.randomUUID(), text: INPUT },
  });
}

type Step = ConversationRuntimeTurn | null | Error;

/** An engine that is started and closed, and plays nothing. */
const idleRun = () =>
  ({
    async *events() {},
    finishInput() {},
    async close() {},
  }) as unknown as AgentRun;

/** A host over a scripted source: it stops itself once the script is spent. */
function harness(options: {
  script: Step[];
  run?: ConversationTurnRunner["run"];
  /** Each report's answer, by its place among all reports and its turn. */
  report?: (attempt: number, turnId: string) => "recorded" | "refused" | Error;
  /** Called at each poll, before the script's next step. */
  onPoll?: (poll: number) => void;
  /** Each beat's answer, the turns lost, by the beat's place and its leases. */
  beat?: (
    beat: number,
    leases: string[],
    signal: AbortSignal,
  ) => Promise<string[]> | string[] | Error;
  beatIntervalMs?: number;
  exitDelayMs?: number;
  /** How many engines the sessions have room for, and so turns run at once. */
  room?: number;
}) {
  const lines: string[] = [];
  const reports: Array<{ turnId: string; result: ConversationTurnResult }> = [];
  const ran: string[] = [];
  // Each beat's turns, with the lease each named, in the order sent.
  const beats: Array<Array<{ turn_id: string; lease_id: string }>> = [];
  let clock = 0;
  const sessions = new TopicSessions(
    new TopicDirectories(root),
    fakePermitRelay(),
    {
      now: () => clock,
      ...(options.room === undefined ? {} : { room: options.room }),
    },
  );
  let attempts = 0;
  let polls = 0;
  let host: ConversationHost | undefined;
  const source: ConversationTurnSource = {
    async next() {
      polls += 1;
      options.onPoll?.(polls);
      const step = options.script.shift();
      if (step === undefined) {
        host?.stop("script spent");
        return null;
      }
      if (step instanceof Error) throw step;
      return step;
    },
    async report(turn, result) {
      attempts += 1;
      const answer = options.report?.(attempts, turn.turn_id) ?? "recorded";
      if (answer instanceof Error) throw answer;
      reports.push({ turnId: turn.turn_id, result });
      return answer;
    },
    async readTool() {
      return { outcome: "turn_not_held" };
    },
    async decisionTool() {
      return { outcome: "turn_not_held" };
    },
    async followUpTool() {
      return { outcome: "turn_not_held" };
    },
    async waitTool() {
      return { outcome: "turn_not_held" };
    },
    async scheduledWorkTool() {
      return { outcome: "turn_not_held" };
    },
    async handoffTool() {
      return { outcome: "turn_not_held" };
    },
    async beat(leases, signal) {
      const named = leases.map(({ turn_id, lease_id }) => ({
        turn_id,
        lease_id,
      }));
      beats.push(named);
      const answer = await (options.beat?.(
        beats.length,
        named.map((lease) => lease.turn_id),
        signal,
      ) ?? []);
      if (answer instanceof Error) throw answer;
      return answer.map((turnId) => conversationTurnIdSchema.parse(turnId));
    },
  };
  const runner: ConversationTurnRunner = {
    async run(turn, stop) {
      ran.push(turn.turn_id);
      // What a real turn leaves: its topic's session, and its directory.
      await sessions.open(turn.scope.topic_id, idleRun);
      return options.run
        ? options.run(turn, stop)
        : { outcome: "completed", text: ANSWER };
    },
  };
  host = new ConversationHost({
    source,
    runner,
    sessions,
    logger: createConsoleLogger({ write: (line) => lines.push(line) }),
    statusFile: join(root, "..", `status-${crypto.randomUUID()}.json`),
    retryMs: 1,
    ...(options.exitDelayMs === undefined
      ? {}
      : { exitDelayMs: options.exitDelayMs }),
    ...(options.beatIntervalMs === undefined
      ? {}
      : { beatIntervalMs: options.beatIntervalMs }),
  });
  return {
    host,
    beats,
    polls: () => polls,
    attempts: () => attempts,
    lines,
    reports,
    ran,
    sessions,
    tick: (ms: number) => {
      clock += ms;
    },
    events: () => lines.map((line) => JSON.parse(line).event),
    /** How many turns ran, by the log, as each started. */
    inFlight: () =>
      lines
        .map((line) => JSON.parse(line))
        .filter((line) => line.event === "conversation_turn.started")
        .map((line) => line.fields.in_flight),
  };
}

/** Settles once `met` holds, looked at each turn of the event loop. */
async function until(met: () => boolean): Promise<void> {
  while (!met()) await new Promise((resolve) => setImmediate(resolve));
}

/** A turn's result once the runtime stops, however early that was. */
const interruptedAt = (stop: AbortSignal) =>
  new Promise<ConversationTurnResult>((resolve) => {
    const cut = () => resolve({ outcome: "failed", reason: "interrupted" });
    if (stop.aborted) cut();
    else stop.addEventListener("abort", cut, { once: true });
  });

describe("ConversationHost", () => {
  test("takes each turn in order, runs it, reports it, and drops its topic's directory", async () => {
    const [first, second] = [turnOf(), turnOf()];
    const h = harness({ script: [first, null, second], room: 1 });

    await h.host.run();

    expect(h.ran).toEqual([first.turn_id, second.turn_id]);
    expect(h.reports).toEqual([
      { turnId: first.turn_id, result: { outcome: "completed", text: ANSWER } },
      {
        turnId: second.turn_id,
        result: { outcome: "completed", text: ANSWER },
      },
    ]);
    // Stopping drops every session: nothing of either topic is left.
    expect(h.sessions.size).toBe(0);
    expect(await readdir(root)).toEqual([]);
    expect(h.events()).toEqual([
      "conversation_runtime.started",
      "conversation_turn.started",
      "conversation_turn.ended",
      "conversation_turn.reported",
      "conversation_turn.started",
      "conversation_turn.ended",
      "conversation_turn.reported",
      "conversation_runtime.stopping",
      "conversation_runtime.stopped",
    ]);
  });

  test("between polls, drops a session whose topic has been idle for its lifetime", async () => {
    const kept: number[] = [];
    let h: ReturnType<typeof harness> | undefined;
    // The sweep runs before each poll: after the turn, the clock moves to 9
    // minutes idle, then to 10.
    h = harness({
      script: [turnOf(), null, null],
      // One at a time: the turn has ended by the poll after it.
      room: 1,
      onPoll: (poll) => {
        if (poll === 2) h?.tick(9 * 60_000);
        if (poll === 3) {
          kept.push(h?.sessions.size ?? -1);
          h?.tick(60_000);
        }
        if (poll === 4) kept.push(h?.sessions.size ?? -1);
      },
    });

    await h.host.run();

    expect(kept).toEqual([1, 0]);
  });

  test("logs a turn by its ids and outcome, never its input, its answer or its token", async () => {
    const turn = turnOf();
    const h = harness({ script: [turn] });

    await h.host.run();

    const all = h.lines.join("\n");
    expect(all).toContain(turn.turn_id);
    expect(all).toContain(turn.scope.topic_id);
    expect(all).not.toContain(INPUT);
    expect(all).not.toContain(ANSWER);
    expect(all).not.toContain(TOKEN);
  });

  test("starts from an empty topics root, whatever an earlier process left", async () => {
    const stale = new TopicDirectories(root);
    const left = await stale.open(turnOf().scope.topic_id);
    const h = harness({ script: [] });

    await h.host.run();

    expect(await stat(left.root).catch(() => null)).toBeNull();
  });

  test("a poll that fails is tried again; a runner that throws is reported as a failed turn", async () => {
    const turn = turnOf();
    const h = harness({
      script: [new Error("gateway unreachable"), turn],
      run: async () => {
        throw new Error("engine would not start");
      },
    });

    await h.host.run();

    expect(h.reports).toEqual([
      {
        turnId: turn.turn_id,
        result: { outcome: "failed", reason: "runtime_failed" },
      },
    ]);
    expect(h.events()).toContain("conversation_runtime.poll_failed");
    expect(await readdir(root)).toEqual([]);
  });

  test("a poll refused for good is not asked again: it is logged with its code, waits out the delay, and ends the run with that error", async () => {
    const refused = new WorkerGatewayRequestError(
      401,
      "UNAUTHORIZED",
      "POST /next-turn failed with UNAUTHORIZED",
      false,
    );
    const h = harness({ script: [refused, turnOf()], exitDelayMs: 60 });

    const startedAt = performance.now();
    await expect(h.host.run()).rejects.toBe(refused);
    const waited = performance.now() - startedAt;

    expect(waited).toBeGreaterThanOrEqual(55);
    expect(h.polls()).toBe(1);
    expect(h.ran).toEqual([]);
    const line = h.lines
      .map((text) => JSON.parse(text))
      .find((entry) => entry.event === "conversation_runtime.poll_refused");
    expect(line).toMatchObject({
      level: "error",
      fields: {
        status: 401,
        code: "UNAUTHORIZED",
        action: "permanent error, exiting",
      },
    });
    expect(h.sessions.size).toBe(0);
    expect(h.events()).not.toContain("conversation_runtime.poll_failed");
  });

  test("a poll refused for good waits exactly 30000 ms by default, then the process exits 1", async () => {
    expect(PERMANENT_POLL_EXIT_DELAY_MS).toBe(30000);
    const refused = new WorkerGatewayRequestError(
      403,
      "FORBIDDEN",
      "POST /next-turn failed with FORBIDDEN",
      false,
    );
    const h = harness({ script: [refused] });
    const waits: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      waits.push(ms ?? 0);
      return realSetTimeout(fn, 0);
    }) as unknown as typeof setTimeout;
    let code: number;
    try {
      code = await exitCodeOf(
        () => h.host.run(),
        createConsoleLogger({ write: () => undefined }),
      );
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }

    expect(waits).toContain(30000);
    expect(code).toBe(1);
  });

  test("a stop during the exit delay cuts the wait and exits 0", async () => {
    const refused = new WorkerGatewayRequestError(
      403,
      "FORBIDDEN",
      "POST /next-turn failed with FORBIDDEN",
      false,
    );
    const h = harness({ script: [refused], exitDelayMs: 30000 });
    const startedAt = performance.now();
    setTimeout(() => h.host.stop("received SIGTERM"), 30);

    const code = await exitCodeOf(
      () => h.host.run(),
      createConsoleLogger({ write: () => undefined }),
    );

    expect(code).toBe(0);
    expect(performance.now() - startedAt).toBeLessThan(5000);
    expect(h.events()).toContain("conversation_runtime.poll_refused");
  });

  test("the exit of a refused run is one log line with the reason and the error's code", async () => {
    const refused = new WorkerGatewayRequestError(
      403,
      "FORBIDDEN",
      "POST /next-turn failed with FORBIDDEN",
      false,
    );
    const lines: string[] = [];

    const code = await exitCodeOf(
      async () => {
        throw refused;
      },
      createConsoleLogger({ write: (line) => lines.push(line) }),
    );

    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      level: "error",
      event: "conversation_runtime.exited",
      error: {
        code: "FORBIDDEN",
        kind: "WorkerGatewayRequestError",
        message: "No words of its own",
      },
      fields: {
        at: expect.arrayContaining([expect.stringMatching(/:\d+$/)]),
        reason: "영구 오류라 종료",
        status: 403,
      },
    });
  });

  test("a poll that failed the way an outage does is asked again: 429, 5xx, a lost socket and an unknown error", async () => {
    const turn = turnOf();
    const h = harness({
      script: [
        new WorkerGatewayRequestError(429, "RATE_LIMITED", "slow", true),
        new WorkerGatewayRequestError(503, null, "down", true),
        new WorkerGatewayRequestError(0, null, "socket", true),
        new Error("not from the gateway"),
        turn,
      ],
      exitDelayMs: 60_000,
    });

    await h.host.run();

    expect(h.ran).toEqual([turn.turn_id]);
    expect(
      h
        .events()
        .filter((event) => event === "conversation_runtime.poll_failed"),
    ).toHaveLength(4);
  });

  test("a report refused for good is sent once and given up; one that failed like an outage is sent again", async () => {
    const permanent = harness({
      script: [turnOf()],
      report: () =>
        new WorkerGatewayRequestError(400, "BAD_REQUEST", "no", false),
    });
    await permanent.host.run();
    expect(permanent.attempts()).toBe(1);
    expect(permanent.events()).toContain("conversation_turn.report_abandoned");
    expect(permanent.events()).not.toContain("conversation_turn.report_failed");

    const outage = harness({
      script: [turnOf()],
      report: (attempt) =>
        attempt < 3
          ? new WorkerGatewayRequestError(503, null, "down", true)
          : "recorded",
    });
    await outage.host.run();
    expect(outage.attempts()).toBe(3);
    expect(outage.reports).toHaveLength(1);
  });

  test("a report that does not arrive is sent again until it does", async () => {
    const turn = turnOf();
    const h = harness({
      script: [turn],
      report: (attempt) => (attempt < 3 ? new Error("503") : "recorded"),
    });

    await h.host.run();

    expect(h.reports).toHaveLength(1);
    expect(
      h.events().filter((event) => event === "conversation_turn.report_failed"),
    ).toHaveLength(2);
  });

  test("a report still failing at the lease's end is given up, and the next turn is served", async () => {
    const [expired, next] = [turnOf(-1), turnOf()];
    const h = harness({
      script: [expired, next],
      // By turn, not by order: the two run at once and either reports first.
      report: (_attempt, turnId) =>
        turnId === expired.turn_id ? new Error("503") : "recorded",
    });

    await h.host.run();

    expect(h.events()).toContain("conversation_turn.report_abandoned");
    expect(h.reports.map((report) => report.turnId)).toEqual([next.turn_id]);
  });

  test("a refused report is final", async () => {
    const h = harness({ script: [turnOf()], report: () => "refused" });

    await h.host.run();

    expect(h.reports).toHaveLength(1);
    expect(
      h.lines
        .map((line) => JSON.parse(line))
        .find((line) => line.event === "conversation_turn.reported")?.fields
        .reported,
    ).toBe("refused");
  });

  test("a stop lets the running turn end, which is reported as completed, and takes no other", async () => {
    const [running, never] = [turnOf(), turnOf()];
    let host: ConversationHost | undefined;
    let cutAtEnd: boolean | undefined;
    const h = harness({
      script: [running, never],
      // With room for one, the stop comes before another is asked for.
      room: 1,
      run: async (_turn, stop) => {
        host?.stop("received SIGTERM");
        // Time enough for a cut, were the stop one.
        await Bun.sleep(20);
        cutAtEnd = stop.aborted;
        return stop.aborted
          ? { outcome: "failed", reason: "interrupted" }
          : { outcome: "completed", text: ANSWER };
      },
    });
    host = h.host;

    await h.host.run();

    expect(cutAtEnd).toBe(false);
    expect(h.ran).toEqual([running.turn_id]);
    expect(h.polls()).toBe(1);
    expect(h.reports).toEqual([
      {
        turnId: running.turn_id,
        result: { outcome: "completed", text: ANSWER },
      },
    ]);
    expect(h.events().at(-1)).toBe("conversation_runtime.stopped");
  });

  test("at a stop, only a turn still running when its lease ends is cut and reported as interrupted", async () => {
    // One ends a little after the stop, well inside its lease; the other's
    // lease ends first and it never ends by itself.
    const [ends, outlasts] = [turnOf(), turnOf(40)];
    let cutAt: number | undefined;
    const h = harness({
      script: [ends, outlasts],
      run: async (turn, stop) => {
        if (turn.turn_id === outlasts.turn_id) {
          const result = await interruptedAt(stop);
          cutAt = Date.now();
          return result;
        }
        await until(() => h.events().includes("conversation_runtime.stopping"));
        await Bun.sleep(20);
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    // Not before its lease's end.
    expect(cutAt).toBeGreaterThanOrEqual(Date.parse(outlasts.lease_expires_at));
    expect(
      Object.fromEntries(h.reports.map((r) => [r.turnId, r.result.outcome])),
    ).toEqual({ [ends.turn_id]: "completed", [outlasts.turn_id]: "failed" });
    expect(
      h.reports.find((r) => r.turnId === outlasts.turn_id)?.result,
    ).toEqual({ outcome: "failed", reason: "interrupted" });
    expect(
      h.lines
        .map((line) => JSON.parse(line))
        .find((line) => line.event === "conversation_runtime.stopping")?.fields
        .in_flight,
    ).toBe(2);
  });

  test("the chart's and Compose's stop grace are the lease and the report's margin", () => {
    const read = (path: string) =>
      readFileSync(join(import.meta.dir, "../../../..", path), "utf8");
    const values = Bun.YAML.parse(read("deploy/helm/werft/values.yaml")) as {
      conversationRuntime: { terminationGracePeriodSeconds: number };
    };
    const compose = Bun.YAML.parse(read("infra/compose.core.yml")) as {
      services: Record<string, { stop_grace_period?: string }>;
    };
    expect(STOP_GRACE_SECONDS).toBe(165);
    expect(values.conversationRuntime.terminationGracePeriodSeconds).toBe(
      STOP_GRACE_SECONDS,
    );
    expect(compose.services["conversation-runtime"]?.stop_grace_period).toBe(
      `${STOP_GRACE_SECONDS}s`,
    );
  });

  test("turns of two topics run at once: the second starts before the first ends, and both are reported", async () => {
    const [first, second] = [turnOf(), turnOf()];
    const marks: string[] = [];
    const name = (turn: ConversationRuntimeTurn) =>
      turn.turn_id === first.turn_id ? "first" : "second";
    const h = harness({
      script: [first, second],
      run: async (turn) => {
        marks.push(`start ${name(turn)}`);
        // Neither ends until both have started.
        await until(() => marks.length >= 2);
        marks.push(`end ${name(turn)}`);
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    // Both started before either ended, whichever engine was up first.
    expect(marks.slice(0, 2).sort()).toEqual(["start first", "start second"]);
    expect(marks.slice(2).sort()).toEqual(["end first", "end second"]);
    expect(h.inFlight()).toEqual([1, 2]);
    expect(h.reports.map((report) => report.turnId).sort()).toEqual(
      [first.turn_id, second.turn_id].sort(),
    );
    expect(h.sessions.size).toBe(0);
  });

  test("two turns of one topic run one after the other, though both were handed out", async () => {
    const first = turnOf();
    const second = { ...turnOf(), scope: first.scope };
    const marks: string[] = [];
    const name = (turn: ConversationRuntimeTurn) =>
      turn.turn_id === first.turn_id ? "first" : "second";
    const h = harness({
      script: [first, second],
      run: async (turn) => {
        marks.push(`start ${name(turn)}`);
        // Long enough for the other to start, were it not made to wait.
        await Bun.sleep(20);
        marks.push(`end ${name(turn)}`);
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(marks).toEqual([
      "start first",
      "end first",
      "start second",
      "end second",
    ]);
    expect(h.inFlight()).toEqual([1, 1]);
    expect(h.reports.map((report) => report.turnId)).toEqual([
      first.turn_id,
      second.turn_id,
    ]);
  });

  test("a turn that waits for its topic's turn and starts after the stop is still cut at its lease's end", async () => {
    const first = turnOf();
    const second = { ...turnOf(60), scope: first.scope };
    const h = harness({
      script: [first, second],
      run: async (turn, cut) => {
        if (turn.turn_id === second.turn_id) return interruptedAt(cut);
        // The first ends after the stop, so the second starts after it too.
        await until(() => h.events().includes("conversation_runtime.stopping"));
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(h.ran).toEqual([first.turn_id, second.turn_id]);
    expect(h.reports).toEqual([
      { turnId: first.turn_id, result: { outcome: "completed", text: ANSWER } },
      {
        turnId: second.turn_id,
        result: { outcome: "failed", reason: "interrupted" },
      },
    ]);
    expect(h.sessions.size).toBe(0);
  });

  test("with two turns running and room for two, no third is asked for until one ends", async () => {
    // The second's lease ends early, so the stop that ends the run cuts it.
    const [first, second, third] = [turnOf(), turnOf(40), turnOf()];
    const started: string[] = [];
    let release = () => {};
    const firstEnds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = harness({
      script: [first, second, third],
      room: 2,
      run: async (turn, stop) => {
        started.push(turn.turn_id);
        if (turn.turn_id === first.turn_id) await firstEnds;
        // The second runs until the script is spent and the host stops.
        if (turn.turn_id === second.turn_id) return interruptedAt(stop);
        return { outcome: "completed", text: ANSWER };
      },
    });
    const run = h.host.run();

    await until(() => started.length === 2);
    // Time enough for a poll, were one made.
    await Bun.sleep(20);
    expect(h.polls()).toBe(2);

    release();
    await run;
    expect(started.slice(0, 2).sort()).toEqual(
      [first.turn_id, second.turn_id].sort(),
    );
    expect(started[2]).toBe(third.turn_id);
    expect(h.inFlight()).toEqual([1, 2, 2]);
  });

  test("a stop cuts every turn still running at its lease's end: each is reported as interrupted before the sessions are dropped", async () => {
    const [first, second] = [turnOf(30), turnOf(60)];
    const h = harness({
      script: [first, second],
      // The script spent, the harness stops the host with both running.
      run: (_turn, stop) => interruptedAt(stop),
    });

    await h.host.run();

    expect(h.reports.map((report) => report.result)).toEqual([
      { outcome: "failed", reason: "interrupted" },
      { outcome: "failed", reason: "interrupted" },
    ]);
    expect(h.reports.map((report) => report.turnId).sort()).toEqual(
      [first.turn_id, second.turn_id].sort(),
    );
    expect(h.sessions.size).toBe(0);
    expect(h.events().at(-1)).toBe("conversation_runtime.stopped");
    expect(h.events().lastIndexOf("conversation_turn.reported")).toBeLessThan(
      h.events().indexOf("conversation_runtime.stopped"),
    );
  });

  test("a run that ends on a refused poll cuts the turns still running, and reports them", async () => {
    const turn = turnOf();
    const h = harness({
      script: [
        turn,
        new WorkerGatewayRequestError(401, "UNAUTHORIZED", "refused", false),
      ],
      exitDelayMs: 5,
      run: (_turn, stop) => interruptedAt(stop),
    });

    await expect(h.host.run()).rejects.toThrow("refused");

    expect(h.reports).toEqual([
      {
        turnId: turn.turn_id,
        result: { outcome: "failed", reason: "interrupted" },
      },
    ]);
    expect(h.sessions.size).toBe(0);
  });

  test("writes when it last reached the control host, which the health check reads", async () => {
    const statusFile = join(root, "status.json");
    const lines: string[] = [];
    const topicsRoot = join(root, "topics");
    await (await import("node:fs/promises")).mkdir(topicsRoot);
    let host: ConversationHost | undefined;
    host = new ConversationHost({
      source: {
        async next() {
          host?.stop("done");
          return null;
        },
        async report() {
          return "recorded";
        },
        async readTool() {
          return { outcome: "turn_not_held" };
        },
        async decisionTool() {
          return { outcome: "turn_not_held" };
        },
        async followUpTool() {
          return { outcome: "turn_not_held" };
        },
        async waitTool() {
          return { outcome: "turn_not_held" };
        },
        async scheduledWorkTool() {
          return { outcome: "turn_not_held" };
        },
        async handoffTool() {
          return { outcome: "turn_not_held" };
        },
        async beat() {
          return [];
        },
      },
      runner: { run: async () => ({ outcome: "completed", text: "" }) },
      sessions: new TopicSessions(
        new TopicDirectories(topicsRoot),
        fakePermitRelay(),
      ),
      logger: createConsoleLogger({ write: (line) => lines.push(line) }),
      statusFile,
    });

    expect(await healthy({ CONVERSATION_STATUS_FILE: statusFile })).toBe(false);
    await host.run();

    const { polled_at } = JSON.parse(await readFile(statusFile, "utf8"));
    expect(
      await healthy(
        { CONVERSATION_STATUS_FILE: statusFile },
        Date.parse(polled_at) + CONVERSATION_RUNTIME_STALE_MS - 1_000,
      ),
    ).toBe(true);
    expect(
      await healthy(
        { CONVERSATION_STATUS_FILE: statusFile },
        Date.parse(polled_at) + CONVERSATION_RUNTIME_STALE_MS + 1_000,
      ),
    ).toBe(false);
  });
});

describe("the beats that keep a held turn's lease", () => {
  const ids = (beat: Array<{ turn_id: string }>) =>
    beat.map((lease) => lease.turn_id).sort();

  test("while turns are held, each beat names every one with its lease, an interval after the last; with none held, none goes out", async () => {
    const [first, second] = [turnOf(), turnOf()];
    const sentAt: number[] = [];
    let beforeAny: number | undefined;
    const h = harness({
      // Two empty polls first: nothing is held yet.
      script: [null, null, first, second],
      beatIntervalMs: 20,
      onPoll: (poll) => {
        if (poll === 3) beforeAny = h.beats.length;
      },
      beat: () => {
        sentAt.push(Date.now());
        return [];
      },
      run: async () => {
        await until(
          () => h.beats.filter((beat) => beat.length === 2).length >= 3,
        );
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();
    const afterRun = h.beats.length;
    await Bun.sleep(100);

    expect(beforeAny).toBe(0);
    const both = h.beats.filter((beat) => beat.length === 2);
    expect(both.length).toBeGreaterThanOrEqual(3);
    for (const beat of both) {
      expect(beat).toContainEqual({
        turn_id: first.turn_id,
        lease_id: first.lease_id,
      });
      expect(beat).toContainEqual({
        turn_id: second.turn_id,
        lease_id: second.lease_id,
      });
    }
    // Past the two told at once as each turn was taken, an interval apart
    // (timed from just before each was sent, on a millisecond clock).
    for (const [i, at] of sentAt.entries()) {
      if (i >= 2) {
        expect(at - (sentAt[i - 1] as number)).toBeGreaterThanOrEqual(18);
      }
    }
    expect(h.beats.length).toBe(afterRun);
  });

  test("with no interval given, beats are the session worker's heartbeat interval apart", async () => {
    const sentAt: number[] = [];
    const h = harness({
      script: [turnOf()],
      beat: () => {
        sentAt.push(Date.now());
        return [];
      },
      run: async () => {
        await until(() => sentAt.length >= 2);
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(WORKER_HEARTBEAT_INTERVAL_MS).toBe(2_000);
    // Timed from just before the first was sent, on a millisecond clock.
    const gap = (sentAt[1] as number) - (sentAt[0] as number);
    expect(gap).toBeGreaterThanOrEqual(1_990);
    expect(gap).toBeLessThan(2_500);
  }, 10_000);

  test("a turn taken is told at once, not an interval later, also one taken an instant after a beat", async () => {
    const [first, second] = [turnOf(), turnOf()];
    const h = harness({
      // One at a time: the second is taken after the first's beat went out.
      script: [first, second],
      room: 1,
      // Far past the test's own time limit: only a beat sent at once is seen.
      beatIntervalMs: 60_000,
      run: async (turn) => {
        await until(() =>
          h.beats.some((beat) => ids(beat).includes(turn.turn_id)),
        );
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(h.beats).toEqual([
      [{ turn_id: first.turn_id, lease_id: first.lease_id }],
      [{ turn_id: second.turn_id, lease_id: second.lease_id }],
    ]);
  });

  test("a turn a beat says is lost is cut and its topic's next turn starts at once; the other topic's turn runs on", async () => {
    const lost = turnOf();
    const after = { ...turnOf(), scope: lost.scope };
    const other = turnOf();
    let told = false;
    let toldAtBeat = 0;
    let otherCut: boolean | undefined;
    const h = harness({
      script: [lost, after, other],
      beatIntervalMs: 10,
      beat: (_beat, leases) => {
        if (!told) {
          if (!leases.includes(other.turn_id)) return [];
          if (!h.ran.includes(lost.turn_id) || !h.ran.includes(other.turn_id)) {
            return [];
          }
          told = true;
          toldAtBeat = h.beats.length;
        }
        // The control host says so each time it is named.
        return leases.includes(lost.turn_id) ? [lost.turn_id] : [];
      },
      run: async (turn, stop) => {
        // Cut only by the beat: its lease and the stop's are 150 s away.
        if (turn.turn_id === lost.turn_id) {
          const cut = await interruptedAt(stop);
          // Still running while several more beats go out.
          await until(() => h.beats.length >= toldAtBeat + 4);
          return cut;
        }
        if (turn.turn_id === other.turn_id) {
          await until(() => h.ran.includes(after.turn_id));
          otherCut = stop.aborted;
        }
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(
      Object.fromEntries(h.reports.map((r) => [r.turnId, r.result])),
    ).toEqual({
      [lost.turn_id]: { outcome: "failed", reason: "interrupted" },
      [after.turn_id]: { outcome: "completed", text: ANSWER },
      [other.turn_id]: { outcome: "completed", text: ANSWER },
    });
    expect(otherCut).toBe(false);
    const said = h.lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.event === "conversation_turn.lost");
    // Said once, though beats went on while it ran its last.
    expect(h.beats.length).toBeGreaterThanOrEqual(toldAtBeat + 4);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({
      level: "warn",
      conversation_turn_id: lost.turn_id,
      fields: { lease_id: lost.lease_id, topic_id: lost.scope.topic_id },
    });
    // Not named again once lost.
    const toldAt = h.beats.findIndex(
      (beat) =>
        ids(beat).includes(other.turn_id) && ids(beat).includes(lost.turn_id),
    );
    expect(
      h.beats
        .slice(toldAt + 1)
        .some((beat) => ids(beat).includes(lost.turn_id)),
    ).toBe(false);
  });

  test("a beat that fails, by a 5xx, a refusal or a lost socket, is one missed: the turn runs on, the next beat goes out, and the run ends as usual", async () => {
    const turn = turnOf();
    const h = harness({
      script: [turn],
      beatIntervalMs: 10,
      beat: (beat) =>
        [
          new WorkerGatewayRequestError(503, null, "down", true),
          new WorkerGatewayRequestError(403, "FORBIDDEN", "no route", false),
          new WorkerGatewayRequestError(0, null, "socket", true),
        ][beat - 1] ?? [],
      run: async (_turn, stop) => {
        await until(() => h.beats.length >= 5);
        // A failed beat never cuts the turn it held.
        return stop.aborted
          ? { outcome: "failed", reason: "interrupted" }
          : { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(h.reports).toEqual([
      { turnId: turn.turn_id, result: { outcome: "completed", text: ANSWER } },
    ]);
    const said = h.lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.event.startsWith("conversation_runtime.beat_"));
    // A run of failures is one warning, and its end one line.
    expect(said.map((line) => [line.level, line.event])).toEqual([
      ["warn", "conversation_runtime.beat_failed"],
      ["info", "conversation_runtime.beat_restored"],
    ]);
    expect(said[0].fields).toMatchObject({ status: 503 });
    expect(h.events().at(-1)).toBe("conversation_runtime.stopped");
  });

  test("a turn waiting behind its topic's turn and a turn whose report is sent again are named in the beats too", async () => {
    const running = turnOf();
    const waiting = { ...turnOf(), scope: running.scope };
    const reporting = turnOf();
    // Named by a beat sent while the one had not started and while the
    // other's report was failing: not only by the beat sent as each was taken.
    const named = { waiting: false, reporting: false };
    let reportFailed = false;
    const h = harness({
      script: [running, waiting, reporting],
      beatIntervalMs: 10,
      beat: (_beat, leases) => {
        if (
          leases.includes(waiting.turn_id) &&
          !h.ran.includes(waiting.turn_id)
        )
          named.waiting = true;
        if (leases.includes(reporting.turn_id) && reportFailed)
          named.reporting = true;
        return [];
      },
      report: (_attempt, turnId) => {
        if (turnId !== reporting.turn_id || named.reporting) return "recorded";
        reportFailed = true;
        return new Error("503");
      },
      run: async (turn) => {
        if (turn.turn_id === running.turn_id) {
          await until(() => named.waiting && named.reporting);
        }
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(named).toEqual({ waiting: true, reporting: true });
    expect(h.reports.map((report) => report.turnId).sort()).toEqual(
      [running.turn_id, waiting.turn_id, reporting.turn_id].sort(),
    );
  });

  test("a beat not answered within the interval is given up, and the next goes out", async () => {
    const signals: AbortSignal[] = [];
    const h = harness({
      script: [turnOf()],
      beatIntervalMs: 20,
      beat: (beat, _leases, signal) => {
        signals.push(signal);
        if (beat > 1) return [];
        // Answers only by failing once the runtime gives it up.
        return new Promise<string[]>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      },
      run: async () => {
        await until(() => h.beats.length >= 2);
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();

    expect(signals[0]?.aborted).toBe(true);
    expect(h.beats.length).toBeGreaterThanOrEqual(2);
  });

  test("beats go on through a stop while a turn still runs, and end once every turn is reported", async () => {
    let atStop = 0;
    const h = harness({
      // The script spent, the harness stops the host with the turn running.
      script: [turnOf()],
      beatIntervalMs: 10,
      run: async () => {
        await until(() => h.events().includes("conversation_runtime.stopping"));
        atStop = h.beats.length;
        await until(() => h.beats.length >= atStop + 2);
        return { outcome: "completed", text: ANSWER };
      },
    });

    await h.host.run();
    const atEnd = h.beats.length;
    await Bun.sleep(50);

    expect(atEnd).toBeGreaterThanOrEqual(atStop + 2);
    expect(h.beats.length).toBe(atEnd);
    expect(h.events().at(-1)).toBe("conversation_runtime.stopped");
  });
});
