import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  type ConversationRuntimeTurn,
  type ConversationTopicId,
  conversationRuntimeTurnSchema,
} from "@werft-ai/contracts";
import type {
  AgentRun,
  RuntimeEvent,
  RuntimeHostDeps,
  RuntimeModule,
  RuntimeStart,
} from "@werft-ai/runtime-core";
import { fakeConversationTools } from "../testing/fake-conversation-tools.ts";
import { fakePermitRelay } from "../testing/fake-permit-relay.ts";
import { TopicDirectories } from "./topic-directories.ts";
import { type TopicEngines, TopicSessions } from "./topic-sessions.ts";
import { createConversationTurnRunner } from "./turn-runner.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "topic-sessions-"));
});
afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const topic = () => crypto.randomUUID() as ConversationTopicId;

/**
 * An engine module whose every run answers each input it is sent with
 * `reply(input)` and stays quiet by its decision tool, or ends the turn in
 * error when that is null; it counts starts and closes, and keeps what each
 * run was sent and the process observer it was started under. Each run's
 * `ready` waits on `ready()`.
 */
function engine(
  reply: (text: string) => string | null = () => "ok",
  ready: () => Promise<void> = async () => {},
) {
  const runs: { sent: string[]; closed: boolean }[] = [];
  const observers: RuntimeHostDeps["processObserver"][] = [];
  const module = {
    descriptor: { kind: "test_engine" },
    builtinTools: ["Bash"],
    eventCodec: {
      kind: "test_engine",
      withNeutralFields: (event: unknown) => event,
    },
    createRuntime: (deps: RuntimeHostDeps) => ({
      start: (start: RuntimeStart) => {
        observers.push(deps.processObserver);
        const record = { sent: [] as string[], closed: false };
        runs.push(record);
        const waiting: ((event: RuntimeEvent[]) => void)[] = [];
        const queued: RuntimeEvent[][] = [];
        const quiet = start.bundle.localToolServers?.[0]?.tools.find(
          (tool) => tool.name === "no_reply",
        );
        const push = (events: RuntimeEvent[]) => {
          const next = waiting.shift();
          if (next) next(events);
          else queued.push(events);
        };
        return {
          ready: async () => {
            await ready();
            return {};
          },
          send: ({ message }: { message: string }) => {
            record.sent.push(message);
            const answer = reply(message);
            if (answer === null) return push([ended(true)]);
            void quiet
              ?.call(new AbortController().signal, { reason: answer })
              .then(() =>
                push([
                  {
                    type: "public",
                    event: { event: "assistant", data: { text: answer } },
                  } as RuntimeEvent,
                  ended(false),
                ]),
              );
          },
          async *events() {
            for (;;) {
              const batch =
                queued.shift() ??
                (await new Promise<RuntimeEvent[]>((resolve) =>
                  waiting.push(resolve),
                ));
              yield* batch;
            }
          },
          abort: () => {},
          finishInput: () => {},
          close: async () => {
            record.closed = true;
          },
        } as unknown as AgentRun;
      },
    }),
  } as unknown as RuntimeModule;
  return { module, runs, observers };
}

const ended = (isError: boolean): RuntimeEvent => ({
  type: "turn.ended",
  turn: {
    isError,
    abortedByStop: false,
    budgetExceeded: false,
    ...(isError ? { failure: { reason: "error_during_execution" } } : {}),
    engineResult: {},
    cost: { countRestarted: false, unknown: true },
    inputs: [],
  },
});

function turnOf(
  topicId: ConversationTopicId,
  text: string,
  check?: "keep" | "drop",
): ConversationRuntimeTurn {
  return conversationRuntimeTurnSchema.parse({
    turn_id: crypto.randomUUID(),
    lease_id: crypto.randomUUID(),
    lease_expires_at: "2026-11-24T00:02:30.000Z",
    scope: {
      workspace_id: crypto.randomUUID(),
      agent_id: crypto.randomUUID(),
      conversation_id: crypto.randomUUID(),
      topic_id: topicId,
    },
    model: "claude-haiku-5",
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "egress_token", token: `wec_${crypto.randomUUID()}` },
    },
    call: { max_tokens: 1_024 },
    input: { id: crypto.randomUUID(), text },
    fresh_input: { id: crypto.randomUUID(), text: `context: ${text}` },
    ...(check === undefined ? {} : { topic_session: check }),
  });
}

function setup(
  options: {
    maxBytes?: number;
    room?: number;
    ready?: () => Promise<void>;
  } = {},
) {
  let clock = 0;
  const e = engine(undefined, options.ready);
  const relay = fakePermitRelay();
  const sessions = new TopicSessions(new TopicDirectories(root), relay, {
    now: () => clock,
    ...(options.room === undefined ? {} : { room: options.room }),
  });
  const runner = createConversationTurnRunner({
    runtime: e.module,
    sessions,
    relay,
    tools: fakeConversationTools(),
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
  });
  const live = new AbortController().signal;
  return {
    ...e,
    relay,
    sessions,
    run: (turn: ConversationRuntimeTurn) => runner.run(turn, live),
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("a topic's session", () => {
  test("goes on for a kept turn within its idle time, and is new past it", async () => {
    const s = setup();
    const t = topic();
    await s.run(turnOf(t, "one"));
    s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS - 1);
    await s.run(turnOf(t, "two", "keep"));
    // The idle time counts from the last turn's end.
    s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS - 1);
    await s.run(turnOf(t, "three", "keep"));
    s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);
    await s.run(turnOf(t, "four", "keep"));

    expect(s.runs.map((run) => run.sent)).toEqual([
      ["context: one", "two", "three"],
      ["context: four"],
    ]);
    expect(s.runs.map((run) => run.closed)).toEqual([true, false]);
  });

  test("is new for a turn on another model, provider or output cap than it started on", async () => {
    const s = setup();
    const t = topic();
    await s.run(turnOf(t, "one"));
    await s.run({ ...turnOf(t, "two", "keep"), model: "claude-sonnet-5" });
    const three = turnOf(t, "three", "keep");
    await s.run({
      ...three,
      model: "claude-sonnet-5",
      call: { ...three.call, max_tokens: 2_048 },
    });
    await s.run({
      ...turnOf(t, "four", "keep"),
      model: "claude-sonnet-5",
      call: { ...three.call, max_tokens: 2_048 },
    });

    expect(s.runs.map((run) => run.sent)).toEqual([
      ["context: one"],
      ["context: two"],
      ["context: three", "four"],
    ]);
  });

  test("is new when the control host's check drops it, or made none", async () => {
    const s = setup();
    const t = topic();
    await s.run(turnOf(t, "one"));
    await s.run(turnOf(t, "two", "drop"));
    await s.run(turnOf(t, "three"));

    expect(s.runs.map((run) => run.sent)).toEqual([
      ["context: one"],
      ["context: two"],
      ["context: three"],
    ]);
  });

  test("is new, never compacted, once its next request would pass its size", async () => {
    // Quoted, "context: one" and "ok" are 18 bytes; "two" and a turn's 1,024
    // of wrapping would make the next request 1,047.
    const s = setup({ maxBytes: 1_047 });
    const t = topic();
    await s.run(turnOf(t, "one"));
    // What the relay saw the engine send counts over what it was given.
    s.relay.sizes.set([...s.relay.permits.keys()][0] ?? "", 2_000);
    await s.run(turnOf(t, "two", "keep"));
    await s.run(turnOf(t, "three", "keep"));

    expect(s.runs.map((run) => run.sent)).toEqual([
      ["context: one", "two"],
      ["context: three"],
    ]);
  });

  test("is dropped with its directory when its turn fails", async () => {
    let fail = false;
    const s = setup();
    const e = engine(() => (fail ? null : "ok"));
    const runner = createConversationTurnRunner({
      runtime: e.module,
      sessions: s.sessions,
      relay: s.relay,
      tools: fakeConversationTools(),
    });
    const live = new AbortController().signal;
    const t = topic();
    await runner.run(turnOf(t, "one"), live);
    fail = true;
    expect((await runner.run(turnOf(t, "two", "keep"), live)).outcome).toBe(
      "failed",
    );

    expect(s.sessions.size).toBe(0);
    expect(await stat(join(root, t)).catch(() => null)).toBeNull();
    expect(e.runs[0]?.closed).toBe(true);
  });

  test("starts its engine under the session's own watch of its processes", async () => {
    const s = setup();
    const t = topic();
    await s.run(turnOf(t, "one"));

    expect(s.observers).toHaveLength(1);
    expect(s.observers[0]).toBeDefined();
    expect(s.observers[0]).toBe((await s.sessions.get(t))?.engines);
  });

  test("of another topic is another engine and directory, which sees nothing of this one", async () => {
    const s = setup();
    const [a, b] = [topic(), topic()];
    await s.run(turnOf(a, "about a"));
    await s.run(turnOf(b, "about b", "keep"));
    await s.run(turnOf(a, "more on a", "keep"));

    expect(s.runs.map((run) => run.sent)).toEqual([
      ["context: about a", "more on a"],
      ["context: about b"],
    ]);
    expect((await readdir(root)).sort()).toEqual([a, b].sort());
  });
});

describe("the runtime's sessions", () => {
  test("hold 8 at most when no memory bound is read: one more drops the one idle longest", async () => {
    const s = setup();
    const topics = Array.from({ length: 8 }, topic);
    for (const t of topics) {
      await s.run(turnOf(t, "hi"));
      s.tick(1_000);
    }
    // The first topic is used again, so the second is now idle longest.
    await s.run(turnOf(topics[0] as ConversationTopicId, "again", "keep"));
    s.tick(1_000);
    const extra = topic();
    await s.run(turnOf(extra, "hi"));

    expect(s.sessions.size).toBe(8);
    expect(s.runs.map((run) => run.closed)).toEqual([
      false,
      true,
      ...Array(7).fill(false),
    ]);
    expect(
      await stat(join(root, topics[1] as string)).catch(() => null),
    ).toBeNull();
  });

  test("a held topic's session is left by a sweep though its idle time is up, and dropped by the next sweep once released", async () => {
    const s = setup();
    const t = topic();
    await s.run(turnOf(t, "hi"));
    s.sessions.hold(t);
    s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);

    await s.sessions.sweep();
    expect(s.sessions.size).toBe(1);
    expect(s.runs.map((run) => run.closed)).toEqual([false]);

    s.sessions.release(t);
    await s.sessions.sweep();
    expect(s.sessions.size).toBe(0);
    expect(s.runs.map((run) => run.closed)).toEqual([true]);
  });

  test("a turn's own session is left by a sweep made while the turn runs, though its idle time is up by then", async () => {
    const s = setup();
    const sweeps: Promise<void>[] = [];
    // As another topic's turn would: a sweep in the middle of the turn "two".
    const e = engine((text) => {
      if (text === "two") {
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);
        sweeps.push(s.sessions.sweep());
      }
      return "ok";
    });
    const runner = createConversationTurnRunner({
      runtime: e.module,
      sessions: s.sessions,
      relay: s.relay,
      tools: fakeConversationTools(),
    });
    const live = new AbortController().signal;
    const t = topic();
    await runner.run(turnOf(t, "one"), live);
    s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS - 1);

    const second = await runner.run(turnOf(t, "two", "keep"), live);
    await Promise.all(sweeps);

    expect(second).toEqual({
      outcome: "completed",
      text: "ok",
      decision: { tool: "no_reply", reason: "ok" },
    });
    expect(sweeps).toHaveLength(1);
    expect(e.runs.map((run) => [run.sent, run.closed])).toEqual([
      [["context: one", "two"], false],
    ]);
    expect(s.sessions.size).toBe(1);
  });

  test("room for one more is made of the idle sessions alone: a held one stays, though it has been idle longest", async () => {
    const s = setup({ room: 2 });
    const [heldLongest, idle, extra] = [topic(), topic(), topic()];
    await s.run(turnOf(heldLongest, "hi"));
    s.tick(1_000);
    await s.run(turnOf(idle, "hi"));
    s.tick(1_000);
    s.sessions.hold(heldLongest);

    await s.run(turnOf(extra, "hi"));

    expect(s.sessions.size).toBe(2);
    expect(s.runs.map((run) => run.closed)).toEqual([false, true, false]);
    expect((await readdir(root)).sort()).toEqual([heldLongest, extra].sort());
  });

  test("turns of more topics than the room, all held at once, each get a session: none is dropped under its turn", async () => {
    let go = () => {};
    const gate = new Promise<void>((resolve) => {
      go = resolve;
    });
    let arrived = () => {};
    const s = setup({
      room: 2,
      ready: () => {
        arrived();
        return gate;
      },
    });
    const topics = [topic(), topic(), topic()];
    const turns = [];
    // One topic at a time, each once the turn before runs in its session:
    // file I/O never decides the order, and no turn ends before all run.
    for (const t of topics) {
      const here = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      turns.push(s.run(turnOf(t, "hi")));
      await here;
    }
    // The third was opened past the room while the other two were held.
    expect(s.sessions.size).toBe(3);
    expect(s.runs.map((run) => run.closed)).toEqual([false, false, false]);

    go();
    const results = await Promise.all(turns);

    expect(results.map((result) => result.outcome)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(s.runs.map((run) => run.closed)).toEqual([false, false, false]);
  });

  test("turns of as many topics as the room, opened at once, leave no more sessions than the room", async () => {
    const s = setup({ room: 2 });
    const before = [topic(), topic()];
    for (const t of before) await s.run(turnOf(t, "hi"));
    s.tick(1_000);

    await Promise.all([topic(), topic()].map((t) => s.run(turnOf(t, "hi"))));

    expect(s.sessions.size).toBe(2);
    // Both sessions from before went, for the two opened together.
    expect(s.runs.map((run) => run.closed)).toEqual([true, true, false, false]);
  });

  test("are none after a reset, which removes what an earlier process left", async () => {
    const s = setup();
    await s.run(turnOf(topic(), "hi"));
    const leftover = await new TopicDirectories(root).open(topic());

    await s.sessions.reset();

    expect(s.sessions.size).toBe(0);
    expect(await readdir(root)).toEqual([]);
    expect(await stat(leftover.root).catch(() => null)).toBeNull();
  });

  test("a sweep drops only those idle for their lifetime", async () => {
    const s = setup();
    const [old, fresh] = [topic(), topic()];
    await s.run(turnOf(old, "hi"));
    s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS - 1_000);
    await s.run(turnOf(fresh, "hi"));
    s.tick(1_000);

    await s.sessions.sweep();

    expect(await readdir(root)).toEqual([fresh]);
  });
});

/** A turn of the event loop: what waits on no engine's exit has run by now. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Sessions whose engines exit when the test says, with what happened to them
 * in order: no process is signalled, and no clock decides.
 */
function held(options: { room?: number } = {}) {
  const log: string[] = [];
  let clock = 0;
  const answers: ((exited: boolean) => void)[] = [];
  const waits: number[] = [];
  let wake = () => {};
  const engines: TopicEngines = {
    onSpawn: (pid) => void log.push(`spawned ${pid}`),
    running: [],
    exited: (waitMs) =>
      new Promise((resolve) => {
        waits.push(waitMs);
        log.push("exit awaited");
        answers.push(resolve);
        wake();
      }),
    kill: () => void log.push("killed"),
  };
  class Logged extends TopicDirectories {
    override async drop(topicId: ConversationTopicId): Promise<void> {
      log.push("removed");
      await super.drop(topicId);
    }
  }
  const relay = fakePermitRelay();
  const sessions = new TopicSessions(new Logged(root), relay, {
    engines: () => engines,
    now: () => clock,
    ...(options.room === undefined ? {} : { room: options.room }),
  });
  const run = {
    events: () => (async function* () {})(),
    finishInput: () => {},
    close: async () => void log.push("closed"),
  } as unknown as AgentRun;
  return {
    log,
    /** How long each wait for an exit was given, in order. */
    waits,
    sessions,
    relay,
    run,
    /** Settles once an exit is being waited for. */
    asked: () =>
      answers.length > 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            wake = resolve;
          }),
    /** The oldest wait for an exit ends: exited, or its time is up. */
    answer: (exited: boolean) => answers.shift()?.(exited),
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("a dropped session's directory", () => {
  test("is removed only once its engine, killed, has exited", async () => {
    const s = held();
    const t = topic();
    await s.sessions.open(t, () => s.run);
    s.log.length = 0;

    const dropping = s.sessions.drop(t);
    await settled();
    // Closed and killed, the engine may still be writing its files.
    expect(s.log).toEqual(["closed", "killed", "exit awaited"]);
    expect((await stat(join(root, t))).isDirectory()).toBe(true);

    s.answer(true);
    await dropping;
    expect(s.log).toEqual(["closed", "killed", "exit awaited", "removed"]);
    expect(await stat(join(root, t)).catch(() => null)).toBeNull();
  });

  test("a topic opened while a drop of it is under way waits for that drop: its directory is removed before it is opened, never after", async () => {
    const s = held();
    const t = topic();
    await s.sessions.open(t, () => s.run);
    s.log.length = 0;

    // As a sweep or another topic's need for room drops it.
    const dropping = s.sessions.drop(t);
    await settled();
    let started = false;
    const opening = s.sessions.open(t, () => {
      started = true;
      return s.run;
    });
    await settled();
    // The open has neither looked at the engine nor started one.
    expect(s.log).toEqual(["closed", "killed", "exit awaited"]);
    expect(started).toBe(false);

    s.answer(true);
    await dropping;
    await opening;
    // The drop's removal, then the open's own of an empty path.
    expect(s.log).toEqual([
      "closed",
      "killed",
      "exit awaited",
      "removed",
      "removed",
    ]);
    expect(started).toBe(true);
    expect((await stat(join(root, t))).isDirectory()).toBe(true);
    expect(s.sessions.size).toBe(1);
  });

  test("is left, and its topic not opened again, while its engine's exit is not seen", async () => {
    const s = held();
    const t = topic();
    await s.sessions.open(t, () => s.run);
    s.log.length = 0;

    const dropping = s.sessions.drop(t);
    await settled();
    s.answer(false);
    await expect(dropping).rejects.toThrow("did not exit");
    expect(s.sessions.size).toBe(0);

    // Opening the topic again ends that engine first, and fails while it lives.
    let started = false;
    const opening = s.sessions.open(t, () => {
      started = true;
      return s.run;
    });
    await settled();
    s.answer(false);
    await expect(opening).rejects.toThrow("did not exit");
    expect(started).toBe(false);
    // Killed once: by a later look its pid may be another process's. Waited
    // for once: the later look is given no time.
    expect(s.log).toEqual(["closed", "killed", "exit awaited", "exit awaited"]);
    expect(s.waits.map((ms) => ms > 0)).toEqual([true, false]);
    expect((await stat(join(root, t))).isDirectory()).toBe(true);

    // Once it has exited, the next drop removes what it left.
    const again = s.sessions.drop(t);
    await settled();
    s.answer(true);
    await again;
    expect(s.log.slice(-2)).toEqual(["exit awaited", "removed"]);
    expect(await stat(join(root, t)).catch(() => null)).toBeNull();
  });

  test("is removed, when its start fails, once what the start left running has exited", async () => {
    const s = held();
    const t = topic();
    const opening = s.sessions.open(t, (_directory, _key, engines) => {
      engines.onSpawn(4242, () => {});
      throw new Error("no start");
    });
    await s.asked();
    // The first removal is of what the topic's path held before this open.
    expect(s.log).toEqual([
      "removed",
      "spawned 4242",
      "killed",
      "exit awaited",
    ]);
    expect((await stat(join(root, t))).isDirectory()).toBe(true);

    s.answer(true);
    await expect(opening).rejects.toThrow("no start");
    expect(s.log.at(-1)).toBe("removed");
    expect(await stat(join(root, t)).catch(() => null)).toBeNull();
  });

  test("a failed turn whose engine's exit is not seen keeps its own reason; its topic's next turn fails, and starts no engine, until the exit is seen", async () => {
    const s = held();
    let fail = false;
    const e = engine(() => (fail ? null : "ok"));
    const runner = createConversationTurnRunner({
      runtime: e.module,
      sessions: s.sessions,
      relay: s.relay,
      tools: fakeConversationTools(),
    });
    const live = new AbortController().signal;
    const t = topic();
    await runner.run(turnOf(t, "one"), live);

    fail = true;
    const failing = runner.run(turnOf(t, "two", "keep"), live);
    await s.asked();
    s.answer(false);
    expect(await failing).toEqual({
      outcome: "failed",
      reason: "engine_failed",
      detail: "error_during_execution",
    });
    expect((await stat(join(root, t))).isDirectory()).toBe(true);

    fail = false;
    const refused = runner.run(turnOf(t, "three"), live);
    // Looked at twice: by the sweep before the turn's session is read, then
    // by the open.
    await s.asked();
    s.answer(false);
    await s.asked();
    s.answer(false);
    expect(await refused).toEqual({
      outcome: "failed",
      reason: "runtime_failed",
    });
    expect(e.runs).toHaveLength(1);
    expect((await stat(join(root, t))).isDirectory()).toBe(true);

    const served = runner.run(turnOf(t, "four"), live);
    await s.asked();
    s.answer(true);
    expect((await served).outcome).toBe("completed");
    expect(e.runs.map((run) => run.sent)).toEqual([
      ["context: one", "two"],
      ["context: four"],
    ]);
  });

  test("an engine whose exit is not seen holds back neither the sweep's other drops nor another topic's turn, and a later sweep removes what it left", async () => {
    const s = held();
    const e = engine();
    const runner = createConversationTurnRunner({
      runtime: e.module,
      sessions: s.sessions,
      relay: s.relay,
      tools: fakeConversationTools(),
    });
    const live = new AbortController().signal;
    const [stuck, idle, fresh] = [topic(), topic(), topic()];
    await runner.run(turnOf(stuck, "a"), live);
    await runner.run(turnOf(idle, "b"), live);
    s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS - 1);
    await runner.run(turnOf(fresh, "c"), live);
    s.tick(1);
    s.log.length = 0;

    // The turn's look for its session sweeps the two that are idle by now.
    const turn = runner.run(turnOf(fresh, "more", "keep"), live);
    await s.asked();
    await settled();
    // Both killed and both exits waited for before either is answered.
    expect(s.log).toEqual(["killed", "killed", "exit awaited", "exit awaited"]);
    s.answer(false);
    s.answer(true);
    expect((await turn).outcome).toBe("completed");
    expect(e.runs.map((run) => run.sent)).toEqual([
      ["context: a"],
      ["context: b"],
      ["context: c", "more"],
    ]);
    expect((await readdir(root)).sort()).toEqual([stuck, fresh].sort());

    // Looked at again without a wait or a second kill; removed once it exited.
    const again = s.sessions.sweep();
    await s.asked();
    s.answer(true);
    await again;
    expect(s.waits.at(-1)).toBe(0);
    expect(s.waits.slice(0, 2).every((ms) => ms > 0)).toBe(true);
    expect(s.log.filter((entry) => entry === "killed")).toHaveLength(2);
    expect(await readdir(root)).toEqual([fresh]);
  });

  test("a session dropped for room whose engine's exit is not seen does not fail the topic being opened, nor cost it a second wait", async () => {
    const s = held({ room: 2 });
    const [first, second, third] = [topic(), topic(), topic()];
    await s.sessions.open(first, () => s.run);
    s.tick(1);
    await s.sessions.open(second, () => s.run);
    s.tick(1);
    s.log.length = 0;

    const opening = s.sessions.open(third, () => s.run);
    await s.asked();
    s.answer(false);
    expect((await opening).topicId).toBe(third);
    // After what the topic's path held before, the one idle longest was
    // dropped, and no other for it.
    expect(s.log).toEqual(["removed", "closed", "killed", "exit awaited"]);
    expect(s.sessions.size).toBe(2);
    expect((await readdir(root)).sort()).toEqual([first, second, third].sort());
  });
});
