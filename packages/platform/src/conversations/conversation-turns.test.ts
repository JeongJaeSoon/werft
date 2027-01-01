import { describe, expect, jest, test } from "bun:test";
import {
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_FIRST_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  CONVERSATION_TURN_LIMIT_MS,
  CONVERSATION_TURN_TAKES,
  type ConversationTurnResult,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import type {
  ConversationTurnQueue,
  QueuedConversationTurn,
} from "../ports/conversation-turn-queue.ts";
import { conversationRuntimeTokenContract } from "../testing/conversation-runtime-token-contract.ts";
import { conversationTurnQueueContract } from "../testing/conversation-turn-queue-contract.ts";
import {
  createConversationRuntimeTurns,
  createMemoryConversationTurnQueue,
} from "./conversation-turns.ts";
import { createMemoryConversationRuntimeTokenStore } from "./memory-runtime-token-store.ts";
import type { ConversationRuntimeTokenRecord } from "./ports/runtime-token-store.ts";

const START = new Date("2026-11-24T00:00:00.000Z");
const runtimeA = conversationRuntimeIdSchema.parse(crypto.randomUUID());

function queued(sameTopicAs?: QueuedConversationTurn): QueuedConversationTurn {
  return {
    turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
    scope: sameTopicAs?.scope ?? {
      workspace_id: crypto.randomUUID(),
      agent_id: crypto.randomUUID(),
      conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
      topic_id: conversationTopicIdSchema.parse(crypto.randomUUID()),
    },
    model: "claude-haiku-5",
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "egress_token", token: `wec_${crypto.randomUUID()}` },
    },
    call: { max_tokens: 1_024 },
    input: { id: crypto.randomUUID(), text: "hello" },
    fresh_input: { id: crypto.randomUUID(), text: "hello" },
  };
}

const entryAt = (at: Date) => ({
  inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
  attempt: 1,
  priorityClass: "called" as const,
  requester: { kind: "user" as const, id: "U0QUEUE" },
  takeBy: new Date(at.getTime() + 30_000),
  now: at,
});

conversationTurnQueueContract("memory", async () => {
  const rows: ConversationRuntimeTokenRecord[] = [];
  const change = (
    of: (row: ConversationRuntimeTokenRecord) => boolean,
    to: Partial<ConversationRuntimeTokenRecord>,
  ) => {
    for (const [i, row] of rows.entries())
      if (of(row)) rows[i] = { ...row, ...to };
  };
  return {
    queue: createMemoryConversationTurnQueue({
      tokens: { list: async () => rows },
    }),
    turn: async (sameTopicAs) => queued(sameTopicAs),
    async token(seat, origin) {
      if (origin === "enrolled") {
        change((row) => row.seat === seat && row.origin === origin, {
          revokedAt: START,
        });
      }
      const token = { id: crypto.randomUUID(), seat, origin };
      rows.push({
        ...token,
        runtimeId: null,
        enrolledVia: null,
        podUid: null,
        createdAt: START,
        firstUsedAt: null,
        turnsAtOnce: null,
        reportedAt: null,
        revokedAt: null,
        revokeReason: null,
      });
      return token;
    },
    asked: async (token, at) =>
      change((row) => row.id === token.id, { reportedAt: at }),
    takeBack: async (token) =>
      change((row) => row.id === token.id, { revokedAt: START }),
  };
});

conversationRuntimeTokenContract("memory", async () => {
  // Each reads the other, as the table and the queue in the database do.
  const queue: ConversationTurnQueue = createMemoryConversationTurnQueue({
    tokens: { list: () => tokens.list() },
  });
  const tokens = createMemoryConversationRuntimeTokenStore({ queue });
  return { queue, tokens, turn: async () => queued() };
});

/** The service over a memory queue, on a clock the test moves. */
function harness(
  topicSessions?: Parameters<
    typeof createConversationRuntimeTurns
  >[0]["topicSessions"],
) {
  let clock = START.getTime();
  const turns = createConversationRuntimeTurns({
    queue: createMemoryConversationTurnQueue(),
    ...(topicSessions === undefined ? {} : { topicSessions }),
    now: () => new Date(clock),
    // A waiting poll moves the clock instead of the test's time.
    sleep: async (ms) => {
      clock += ms;
    },
  });
  return {
    turns,
    advance(ms: number) {
      clock += ms;
    },
    at: () => new Date(clock),
    async enqueue(turn = queued()) {
      await turns.queue.enqueue(turn, entryAt(new Date(clock)));
      return turn;
    },
  };
}

describe("conversation turns over the memory queue", () => {
  test("[보안] what a turn reported of a channel is not kept with its outcome, and another decision is", async () => {
    const h = harness();
    const said = async (
      decision: NonNullable<
        Extract<ConversationTurnResult, { outcome: "completed" }>["decision"]
      >,
    ) => {
      const { turn_id } = await h.enqueue();
      const leased = await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
      if (leased === null) throw new Error("no turn");
      await h.turns.turnResult({
        runtimeId: runtimeA,
        turnId: turn_id,
        leaseId: leased.lease_id,
        result: { outcome: "completed", text: "", decision },
      });
      return h.turns.queue.outcome(turn_id, h.at());
    };
    expect(
      await said({
        tool: "report_channel",
        findings: [{ text: "the login fails", posts: ["100.0"] }],
        reason: "asked",
      }),
    ).toEqual({ outcome: "completed", text: "" });
    const quiet = { tool: "no_reply", reason: "nothing" } as const;
    expect(await said(quiet)).toEqual({
      outcome: "completed",
      text: "",
      decision: quiet,
    });
  });

  test("the lease is the turn's two minutes and thirty seconds to report it", () => {
    expect(CONVERSATION_TURN_LEASE_MS).toBe(
      CONVERSATION_TURN_LIMIT_MS + 30_000,
    );
    expect(createMemoryConversationTurnQueue().durable).toBe(false);
  });

  test("the turns a runtime runs at once are known from its last poll however long ago, unknown when it did not say or none asked", async () => {
    const h = harness();
    expect(await h.turns.runtimeReport()).toBeNull();

    await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0, turnsAtOnce: 30 });
    expect((await h.turns.runtimeReport())?.turnsAtOnce).toBe(30);
    // A runtime older than the field: unknown, not the last one's answer.
    await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
    expect((await h.turns.runtimeReport())?.turnsAtOnce).toBeNull();

    await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0, turnsAtOnce: 8 });
    h.advance(3_600_000);
    expect(await h.turns.runtimeReport()).toEqual({
      turnsAtOnce: 8,
      reportedAt: new Date("2026-11-24T00:00:00.000Z"),
    });
  });

  test("a runtime's first poll ends the turns another runtime holds before it leases, and logs how many and whose; a poll that does not say so leaves them to their leases", async () => {
    let clock = START.getTime();
    const logged: unknown[] = [];
    const queue = createMemoryConversationTurnQueue();
    const turns = createConversationRuntimeTurns({
      queue,
      now: () => new Date(clock),
      logger: { info: (message, fields) => logged.push({ message, fields }) },
    });
    const runtimeB = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    const held = queued();
    const behind = queued(held);
    await queue.enqueue(held, entryAt(new Date(clock)));
    await queue.enqueue(behind, entryAt(new Date(clock)));
    expect(
      (await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }))?.turn_id,
    ).toBe(held.turn_id);

    for (const firstPoll of [undefined, false]) {
      expect(
        await turns.nextTurn({
          runtimeId: runtimeB,
          waitMs: 0,
          ...(firstPoll === undefined ? {} : { firstPoll }),
        }),
      ).toBeNull();
    }
    expect(await queue.outcome(held.turn_id, new Date(clock))).toBe("pending");
    expect(logged).toEqual([]);

    clock += 1_000;
    expect(
      (
        await turns.nextTurn({
          runtimeId: runtimeB,
          waitMs: 0,
          firstPoll: true,
        })
      )?.turn_id,
    ).toBe(behind.turn_id);
    expect(await queue.outcome(held.turn_id, new Date(clock))).toEqual({
      outcome: "failed",
      reason: "lease_expired",
    });
    expect(logged).toEqual([
      {
        message: "Turns of a runtime gone ended on a new one's poll",
        fields: { turns: 1, runtime_ids: [runtimeA] },
      },
    ]);

    // Its own turns it never ends, and with none of another's, it says nothing.
    expect(
      await turns.nextTurn({ runtimeId: runtimeB, waitMs: 0, firstPoll: true }),
    ).toBeNull();
    expect(await queue.outcome(behind.turn_id, new Date(clock))).toBe(
      "pending",
    );
    expect(logged).toHaveLength(1);
  });

  test("a beat is judged on the service's clock, the one its lease was given on, through the queue it is given for beats; a lease that ran out under its beating runtime is logged with its turn, and one lost another way is not", async () => {
    let clock = START.getTime();
    const logged: unknown[] = [];
    const beats: unknown[] = [];
    const queue = createMemoryConversationTurnQueue();
    const turns = createConversationRuntimeTurns({
      queue,
      beats: {
        beat: (input) => {
          beats.push(input);
          return queue.beat(input);
        },
      },
      now: () => new Date(clock),
      logger: { info: (message, fields) => logged.push({ message, fields }) },
    });
    await queue.enqueue(queued(), entryAt(new Date(clock)));
    await queue.enqueue(queued(), entryAt(new Date(clock)));
    const quiet = await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
    const reported = await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
    if (quiet === null || reported === null) throw new Error("no turn");
    expect(Date.parse(quiet.lease_expires_at)).toBe(
      clock + CONVERSATION_TURN_LEASE_MS,
    );
    const leases = [quiet, reported].map((turn) => ({
      turnId: turn.turn_id,
      leaseId: turn.lease_id,
    }));

    clock += 1_000;
    expect(await turns.beat({ runtimeId: runtimeA, leases })).toEqual([]);
    expect(beats).toEqual([
      {
        runtimeId: runtimeA,
        leases,
        now: new Date(clock),
        beatLeaseMs: CONVERSATION_TURN_BEAT_LEASE_MS,
      },
    ]);
    await queue.report({
      turnId: reported.turn_id,
      leaseId: reported.lease_id,
      runtimeId: runtimeA,
      result: { outcome: "completed", text: "the answer" },
      now: new Date(clock),
    });
    clock += CONVERSATION_TURN_BEAT_LEASE_MS - 1;
    expect(await turns.beat({ runtimeId: runtimeA, leases })).toEqual([
      reported.turn_id,
    ]);
    expect(logged).toEqual([]);

    clock += CONVERSATION_TURN_BEAT_LEASE_MS;
    expect(await turns.beat({ runtimeId: runtimeA, leases })).toEqual([
      quiet.turn_id,
      reported.turn_id,
    ]);
    expect(logged).toEqual([
      {
        message: "Conversation turn lease ran out under a beating runtime",
        fields: {
          runtime_id: runtimeA,
          turn_count: 1,
          turn_ids: [quiet.turn_id],
        },
      },
    ]);
  });

  test("a poll waits for a turn up to its wait, and an aborted one does not wait", async () => {
    const h = harness();

    expect(
      await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 1_000 }),
    ).toBeNull();
    expect(h.at().getTime() - START.getTime()).toBe(1_000);

    const stopped = new AbortController();
    stopped.abort();
    const before = h.at().getTime();
    expect(
      await h.turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 20_000,
        stop: stopped.signal,
      }),
    ).toBeNull();
    expect(h.at().getTime()).toBe(before);
  });

  const HANDED_FOLDERS = {
    key: "f1",
    directories: ["everyone" as const],
    index: "- [note](everyone/note.md)\n",
    files: [
      {
        directory: "everyone" as const,
        path: "note.md",
        body: "- kept\n",
        revision: 3,
      } as never,
    ],
  };
  const CARRIED_FOLDERS = {
    key: "f1",
    folders: ["everyone" as const],
    index: "- [note](everyone/note.md)\n",
    files: [{ folder: "everyone" as const, path: "note.md", body: "- kept\n" }],
  };

  test("a turn is handed out with its agent's memory folders as they stand then; with memory off, or folders that cannot be read, or a runtime that takes none, without them", async () => {
    const taken = async (
      memory: NonNullable<
        Parameters<typeof createConversationRuntimeTurns>[0]["memory"]
      >,
      takes: readonly string[] = ["memory_folders"],
    ) => {
      const turns = createConversationRuntimeTurns({
        queue: createMemoryConversationTurnQueue(),
        memory,
        now: () => START,
      });
      const turn = queued();
      await turns.queue.enqueue(turn, entryAt(START));
      const out = await turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        takes,
      });
      if (out === null) throw new Error("not taken");
      return { turn, out };
    };
    const asked: unknown[] = [];
    const read = async (...of: unknown[]) => {
      asked.push(of);
      return HANDED_FOLDERS;
    };
    const on = await taken(read);
    // The folders for the turn, of its own workspace and agent, and of each
    // file its folder, path and body only.
    expect(asked).toEqual([[on.turn.turn_id, on.turn.scope]]);
    expect(on.out.memory_folders).toEqual(CARRIED_FOLDERS);
    expect((await taken(async () => null)).out).not.toHaveProperty(
      "memory_folders",
    );
    const unread = await taken(async () => {
      throw new Error("the database is away");
    });
    expect(unread.out.turn_id).toBe(unread.turn.turn_id);
    expect(unread.out).not.toHaveProperty("memory_folders");
    // A runtime that did not say it takes them is told of no memory at all.
    const older = await taken(read, ["reads_first"]);
    expect(asked).toHaveLength(1);
    expect(older.out).not.toHaveProperty("memory_folders");
    expect(older.out).not.toHaveProperty("memory");
  });

  test("the topic session check sees the memory folder a turn is handed, none when it has none or it cannot be read", async () => {
    const checked: unknown[] = [];
    for (const memory of [
      async () => HANDED_FOLDERS,
      async () => null,
      async () => {
        throw new Error("the database is away");
      },
    ]) {
      const turns = createConversationRuntimeTurns({
        queue: createMemoryConversationTurnQueue(),
        memory,
        topicSessions: {
          async handOut(turn) {
            checked.push(turn.memory_folders);
            return turn;
          },
          ended() {},
        },
        now: () => START,
      });
      await turns.queue.enqueue(queued(), entryAt(START));
      const out = await turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        takes: ["memory_folders"],
      });
      expect(out?.memory_folders).toEqual(checked.at(-1) as never);
    }
    expect(checked).toEqual([CARRIED_FOLDERS, undefined, undefined]);
  });

  test("a turn carries the read tools an earlier try used only for a runtime that said it takes them; for any other it is looked up by nobody and handed out as it was", async () => {
    const asked: unknown[] = [];
    const taken = async (
      takes?: readonly string[],
      earlierReads: NonNullable<
        Parameters<typeof createConversationRuntimeTurns>[0]["earlierReads"]
      > = async (turnId) => {
        asked.push(turnId);
        return ["read_thread", "read_turns"];
      },
    ) => {
      const turns = createConversationRuntimeTurns({
        queue: createMemoryConversationTurnQueue(),
        earlierReads,
        now: () => START,
      });
      const turn = queued();
      await turns.queue.enqueue(turn, entryAt(START));
      const out = await turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        ...(takes === undefined ? {} : { takes }),
      });
      if (out === null) throw new Error("not taken");
      return { turn, out };
    };

    // A runtime from before the field, and one that names only a field this
    // control host does not know.
    const silent = await taken();
    const later = await taken(["later_field"]);
    expect(asked).toEqual([]);
    for (const { turn, out } of [silent, later]) {
      const { lease_id, lease_expires_at, ...rest } = out;
      expect(JSON.stringify(rest)).toBe(JSON.stringify(turn));
      expect(lease_id).toBeString();
      expect(lease_expires_at).toBeString();
    }

    const named = await taken(["later_field", "reads_first"]);
    expect(asked).toEqual([named.turn.turn_id]);
    expect(named.out.reads_first).toEqual(["read_thread", "read_turns"]);
    const { reads_first: _reads, ...unchanged } = named.out;
    expect(Object.keys(unchanged)).toEqual(Object.keys(silent.out));

    // A first try, and names that cannot be read: the turn runs without.
    expect(
      (await taken(["reads_first"], async () => [])).out,
    ).not.toHaveProperty("reads_first");
    const unread = await taken(["reads_first"], async () => {
      throw new Error("the database is away");
    });
    expect(unread.out.turn_id).toBe(unread.turn.turn_id);
    expect(unread.out).not.toHaveProperty("reads_first");
  });

  test("a turn queued with repository read tools carries them only to a runtime that said it takes them; the topic session check sees them either way", async () => {
    const checked: unknown[] = [];
    const taken = async (
      takes: readonly string[] | undefined,
      tools: readonly string[] | undefined,
    ) => {
      const turns = createConversationRuntimeTurns({
        queue: createMemoryConversationTurnQueue(),
        topicSessions: {
          async handOut(turn) {
            checked.push(turn.repository_read_tools);
            return turn;
          },
          ended() {},
        },
        now: () => START,
      });
      await turns.queue.enqueue(
        {
          ...queued(),
          ...(tools === undefined ? {} : { repository_read_tools: [...tools] }),
        },
        entryAt(START),
      );
      const out = await turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        ...(takes === undefined ? {} : { takes }),
      });
      if (out === null) throw new Error("not taken");
      return out;
    };
    const tools = ["list_repositories", "read_repository_file"];

    // A runtime from before the field, one that takes only an earlier
    // field, and one that names a field this control host does not know.
    for (const takes of [undefined, [], ["reads_first"], ["later_field"]]) {
      expect(await taken(takes, tools)).not.toHaveProperty(
        "repository_read_tools",
      );
    }
    expect(
      (await taken(["reads_first", "repository_read_tools"], tools))
        .repository_read_tools,
    ).toEqual(["list_repositories", "read_repository_file"]);
    // A person's turn is queued with none, whatever its runtime takes.
    expect(
      await taken(["repository_read_tools"], undefined),
    ).not.toHaveProperty("repository_read_tools");
    expect(checked).toEqual([tools, tools, tools, tools, tools, undefined]);
  });

  test("a turn queued with follow-up tools carries them only to a runtime that said it takes them, each field on its own", async () => {
    const HANDS_ON = {
      name: "hand_work",
      description: "Hands work on.",
      input_schema: { type: "object" },
    };
    const taken = async (
      takes: readonly string[] | undefined,
      followUps: readonly string[] | undefined,
    ) => {
      const turns = createConversationRuntimeTurns({
        queue: createMemoryConversationTurnQueue(),
        now: () => START,
      });
      await turns.queue.enqueue(
        {
          ...queued(),
          repository_read_tools: ["list_repositories"],
          channel_read_tools: ["read_channel"],
          wait_tools: ["wait_for"],
          tasks_read_files: true,
          draft_unclear_tasks: true,
          reply_calls_asker: true,
          tasks_keep_times: true,
          scheduled_work_tools: ["scheduled_work"],
          handoff_tools: [HANDS_ON],
          ...(followUps === undefined
            ? {}
            : { follow_up_tools: [...followUps] }),
        },
        entryAt(START),
      );
      const out = await turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        ...(takes === undefined ? {} : { takes }),
      });
      if (out === null) throw new Error("not taken");
      return out;
    };
    const tools = ["set_follow_up"];

    // A runtime from before the field, and ones that take only the other
    // fields, or one this control host does not know.
    for (const takes of [
      undefined,
      [],
      ["reads_first", "repository_read_tools"],
      ["later_field"],
    ]) {
      expect(await taken(takes, tools)).not.toHaveProperty("follow_up_tools");
    }
    const both = await taken(
      ["follow_up_tools", "repository_read_tools"],
      tools,
    );
    expect(both.follow_up_tools).toEqual(["set_follow_up"]);
    expect(both.repository_read_tools).toEqual(["list_repositories"]);
    // Taking the follow-up tools hands no repository read tools with them.
    const followUpsOnly = await taken(["follow_up_tools"], tools);
    expect(followUpsOnly.follow_up_tools).toEqual(["set_follow_up"]);
    expect(followUpsOnly).not.toHaveProperty("repository_read_tools");
    // Nor the channel read tools, which go by their own name.
    expect(followUpsOnly).not.toHaveProperty("channel_read_tools");
    expect(
      (await taken(["channel_read_tools"], tools)).channel_read_tools,
    ).toEqual(["read_channel"]);
    // Nor that its tasks read files.
    expect(followUpsOnly).not.toHaveProperty("tasks_read_files");
    expect((await taken(["tasks_read_files"], tools)).tasks_read_files).toBe(
      true,
    );
    // Nor that an unclear task is drafted, that its question calls who asked,
    // or that its tasks keep a time, to a runtime that takes all but it.
    for (const field of [
      "draft_unclear_tasks",
      "reply_calls_asker",
      "tasks_keep_times",
    ] as const) {
      expect(
        await taken(
          CONVERSATION_TURN_TAKES.filter((take) => take !== field),
          tools,
        ),
      ).not.toHaveProperty(field);
      expect((await taken([field], tools))[field]).toBe(true);
    }
    // Nor the wait tool.
    expect(followUpsOnly).not.toHaveProperty("wait_tools");
    const waitsOnly = await taken(["wait_tools"], tools);
    expect(waitsOnly.wait_tools).toEqual(["wait_for"]);
    // Nor the scheduled work tool, either way.
    expect(waitsOnly).not.toHaveProperty("scheduled_work_tools");
    const workOnly = await taken(["scheduled_work_tools"], tools);
    expect(workOnly.scheduled_work_tools).toEqual(["scheduled_work"]);
    expect(workOnly).not.toHaveProperty("wait_tools");
    // Nor the tools that hand work on.
    expect(followUpsOnly).not.toHaveProperty("handoff_tools");
    expect((await taken(["handoff_tools"], tools)).handoff_tools).toEqual([
      HANDS_ON,
    ]);
    // A turn queued with none has none, whatever its runtime takes.
    expect(await taken(["follow_up_tools"], undefined)).not.toHaveProperty(
      "follow_up_tools",
    );
  });

  test("every turn carries the tools all have before its own, but one that introduces the agent or reads a channel for a run", async () => {
    const tool = (name: string) => ({
      name,
      description: name,
      input_schema: { type: "object" },
    });
    const carried = async (
      turn: Partial<QueuedConversationTurn>,
      takes = ["handoff_tools"],
    ) => {
      const turns = createConversationRuntimeTurns({
        queue: createMemoryConversationTurnQueue(),
        everyTurnTools: [tool("find_work")],
        now: () => START,
      });
      await turns.queue.enqueue({ ...queued(), ...turn }, entryAt(START));
      const out = await turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        takes,
      });
      return out?.handoff_tools?.map(({ name }) => name);
    };
    expect(await carried({})).toEqual(["find_work"]);
    expect(await carried({ handoff_tools: [tool("hand_work")] })).toEqual([
      "find_work",
      "hand_work",
    ]);
    expect(await carried({ decision_tools: ["reply", "no_reply"] })).toEqual([
      "find_work",
    ]);
    for (const only of ["introduce", "report_channel"] as const) {
      expect(await carried({ decision_tools: [only, "no_reply"] })).toBe(
        undefined,
      );
    }
    expect(await carried({}, [])).toBe(undefined);
  });

  test("the topic session check is told whether the runtime takes an instructions notice, and their size", async () => {
    const told: unknown[] = [];
    const h = harness({
      handOut: async (turn, _runtimeId, takesNotice, takesBytes) => {
        told.push([takesNotice, takesBytes]);
        return turn;
      },
      ended() {},
    });
    for (const takes of [
      undefined,
      ["reads_first"],
      ["reads_first", "instructions_notice"],
      ["instructions_notice", "instructions_bytes"],
    ]) {
      await h.enqueue();
      await h.turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        ...(takes === undefined ? {} : { takes }),
      });
    }
    expect(told).toEqual([
      [false, false],
      [false, false],
      [true, false],
      [true, true],
    ]);
  });

  test("a turn is handed out through the topic session check, which learns how it ended", async () => {
    const ended: unknown[] = [];
    const h = harness({
      handOut: async (turn, runtimeId) => {
        expect(runtimeId).toBe(runtimeA);
        return {
          ...turn,
          fresh_input: { ...turn.fresh_input, text: "assembled" },
          topic_session: "keep",
        };
      },
      ended: (turnId, completed) => ended.push({ turnId, completed }),
    });
    const turn = await h.enqueue();

    const out = await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
    if (out === null) throw new Error("not taken");
    expect(out.fresh_input.text).toBe("assembled");
    expect(out.topic_session).toBe("keep");
    const failed: ConversationTurnResult = {
      outcome: "failed",
      reason: "engine_failed",
    };
    const report = {
      runtimeId: runtimeA,
      turnId: turn.turn_id,
      leaseId: out.lease_id,
      result: failed,
    };
    await h.turns.turnResult(report);
    // A repeated report is not news to it.
    await h.turns.turnResult(report);
    expect(ended).toEqual([{ turnId: turn.turn_id, completed: false }]);
  });
});

describe("the limit a conversation turn ended on", () => {
  test("each turn leased is told, with its lease, before the runtime has it", async () => {
    const told: Array<[string, string]> = [];
    const turns = createConversationRuntimeTurns({
      queue: createMemoryConversationTurnQueue(),
      now: () => START,
      leased: async (turn) => {
        told.push([turn.turn_id, turn.lease_expires_at]);
      },
    });
    const turn = queued();
    await turns.queue.enqueue(turn, entryAt(START));
    expect(told).toEqual([]);
    await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
    expect(told).toEqual([
      [
        turn.turn_id,
        new Date(START.getTime() + CONVERSATION_TURN_LEASE_MS).toISOString(),
      ],
    ]);
    // A poll that finds nothing tells nothing.
    await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
    expect(told).toHaveLength(1);
  });
});

test.each([
  ["refuses", async () => "requester_not_allowed" as const],
  [
    "fails",
    async () => {
      throw new Error("the check is down");
    },
  ],
])(
  "a turn whose check %s as it is picked up ends with that, its topic's session untouched, and the poll takes the next",
  async (how, refuses) => {
    const [first, next] = [queued(), queued()];
    const handedOut: string[] = [];
    const turns = createConversationRuntimeTurns({
      queue: createMemoryConversationTurnQueue(),
      now: () => START,
      topicSessions: {
        handOut: async (turn) => {
          handedOut.push(turn.turn_id);
          return turn;
        },
        ended: () => {},
      },
      pickUpCheck: async (turnId) =>
        turnId === first.turn_id ? refuses() : null,
    });
    await turns.queue.enqueue(first, entryAt(START));
    await turns.queue.enqueue(next, entryAt(START));
    const turn = await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
    expect(turn?.turn_id).toBe(next.turn_id);
    expect(handedOut).toEqual([next.turn_id]);
    expect(await turns.queue.outcome(first.turn_id, START)).toEqual({
      outcome: "failed",
      reason: "engine_failed",
      detail:
        how === "refuses" ? "requester_not_allowed" : "requester_unconfirmed",
    });
  },
);

describe("a turn whose getting ready takes long, for a runtime that beats at once", () => {
  const FIRST = CONVERSATION_TURN_FIRST_BEAT_LEASE_MS;
  // Off the server's own beats: the last of them is 1.9 s before its end.
  const SLOW = 3 * FIRST + 1_900;
  // Its folders too, or their read would not be waited for.
  const BEATS = ["beats_at_once", "memory_folders"];
  const expired = { outcome: "failed", reason: "lease_expired" } as const;
  type Deps = Parameters<typeof createConversationRuntimeTurns>[0];

  /** One turn queued and polled for, on a clock and timers the test moves. */
  async function polled(
    slow: (ready: Promise<void>) => Partial<Deps>,
    takes: string[] = BEATS,
  ) {
    let clock = START.getTime();
    let dead = false;
    const ready = Promise.withResolvers<void>();
    const queue = createMemoryConversationTurnQueue();
    const turns = createConversationRuntimeTurns({
      queue,
      now: () => new Date(clock),
      beats: {
        beat: (input) =>
          dead ? new Promise<never>(() => {}) : queue.beat(input),
      },
      ...slow(ready.promise),
    });
    const { turn_id } = queued();
    await queue.enqueue({ ...queued(), turn_id }, entryAt(START));
    const poll = turns.nextTurn({ runtimeId: runtimeA, waitMs: 0, takes });
    return {
      ready: ready.resolve,
      poll,
      die: () => {
        dead = true;
      },
      async pass(ms: number) {
        for (let step = 0; step < ms; step += 100) {
          clock += 100;
          jest.advanceTimersByTime(100);
          for (let n = 0; n < 20; n += 1) await Promise.resolve();
        }
      },
      beat: (lease: { turn_id: typeof turn_id; lease_id: string }) =>
        turns.beat({
          runtimeId: runtimeA,
          leases: [{ turnId: lease.turn_id, leaseId: lease.lease_id as never }],
        }),
      outcome: () => queue.outcome(turn_id, new Date(clock)),
    };
  }

  const waits: Record<string, (ready: Promise<void>) => Partial<Deps>> = {
    "the memory folder": (ready) => ({ memory: () => ready.then(() => null) }),
    "the topic session's check": (ready) => ({
      topicSessions: {
        handOut: (turn) => ready.then(() => turn),
        ended: () => {},
      },
    }),
    "the earlier reads": (ready) => ({
      earlierReads: () => ready.then(() => []),
    }),
    "the permit's new end": (ready) => ({ leased: () => ready }),
    "the check of who asked": (ready) => ({
      pickUpCheck: () => ready.then(() => null),
    }),
  };
  for (const [name, slow] of Object.entries(waits)) {
    test(`is held while ${name} is waited for, and its runtime has the whole 10 s from the answer to beat`, async () => {
      jest.useFakeTimers();
      try {
        const h = await polled(slow, [...BEATS, "reads_first"]);
        await h.pass(SLOW);
        expect(await h.outcome()).toBe("pending");
        h.ready();
        const turn = await h.poll;
        if (turn === null) throw new Error("no turn");
        await h.pass(FIRST - 100);
        expect(await h.beat(turn)).toEqual([]);
        await h.pass(FIRST);
        expect(await h.outcome()).toBe("pending");
      } finally {
        jest.useRealTimers();
      }
    });
  }

  test("ends 10 s after a server that died getting it ready, however long that had taken", async () => {
    jest.useFakeTimers();
    try {
      const h = await polled(() => ({ memory: () => new Promise(() => {}) }));
      await h.pass(SLOW);
      expect(await h.outcome()).toBe("pending");
      h.die();
      await h.pass(FIRST);
      expect(await h.outcome()).toEqual(expired);
    } finally {
      jest.useRealTimers();
    }
  });

  test("once answered, is held no longer than 10 s with no beat of its runtime's", async () => {
    jest.useFakeTimers();
    try {
      const h = await polled((ready) => ({
        memory: () => ready.then(() => null),
      }));
      await h.pass(SLOW);
      h.ready();
      await h.poll;
      await h.pass(FIRST - 100);
      expect(await h.outcome()).toBe("pending");
      await h.pass(100);
      expect(await h.outcome()).toEqual(expired);
    } finally {
      jest.useRealTimers();
    }
  });

  test("is held to no beat of the server's for a runtime that does not say it beats at once", async () => {
    jest.useFakeTimers();
    try {
      const h = await polled(
        (ready) => ({ memory: () => ready.then(() => null) }),
        [],
      );
      await h.pass(FIRST);
      h.ready();
      await h.poll;
      await h.pass(CONVERSATION_TURN_LEASE_MS - FIRST - 100);
      expect(await h.outcome()).toBe("pending");
      await h.pass(100);
      expect(await h.outcome()).toEqual(expired);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("how many turns are out at once", () => {
  test("each ask of a runtime is handed a waiting turn: twelve asks take all twelve topics' turns, no count of the installation's stopping the ninth", async () => {
    const turns = createConversationRuntimeTurns({
      queue: createMemoryConversationTurnQueue(),
      now: () => START,
    });
    for (let n = 0; n < 12; n += 1) {
      await turns.queue.enqueue(queued(), entryAt(START));
    }
    const handed: string[] = [];
    for (let n = 0; n < 12; n += 1) {
      const turn = await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
      if (turn !== null) handed.push(turn.turn_id);
    }

    expect(new Set(handed).size).toBe(12);
    expect(await turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 })).toBeNull();
  });
});

/**
 * The service with a wakeup the test rings and a sleep only the test (or an
 * abort) ends, over a memory queue or the one given.
 */
function heard(
  options: {
    listening?: boolean;
    queue?: ConversationTurnQueue;
    timed?: () => Date | null;
    now?: () => Date;
  } = {},
) {
  const waits: { signal: AbortSignal; ring: () => void }[] = [];
  const sleeps: { ms: number; end: () => void }[] = [];
  const base = options.queue ?? createMemoryConversationTurnQueue();
  const timed = options.timed;
  const turns = createConversationRuntimeTurns({
    queue:
      timed === undefined
        ? base
        : { ...base, nextTimedChange: async () => timed() },
    now: options.now ?? (() => START),
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        sleeps.push({ ms, end: resolve });
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
    wakeup: {
      listening: options.listening ?? true,
      wait: (signal) =>
        new Promise<void>((resolve) => {
          waits.push({ signal, ring: resolve });
          signal.addEventListener("abort", () => resolve(), { once: true });
        }),
    },
  });
  return { turns, waits, sleeps };
}

// Long enough for a poll to look at the queue and start its wait.
const looked = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a poll that hears the queue change", () => {
  test("told of a queued turn, a waiting poll takes it without waiting out its sleep", async () => {
    const h = heard();
    const poll = h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 20_000 });
    await looked();
    expect(h.waits).toHaveLength(1);
    // Nothing in the queue is timed: it would look again after the fallback.
    expect(h.sleeps.map((sleep) => sleep.ms)).toEqual([5_000]);

    const turn = queued();
    await h.turns.queue.enqueue(turn, entryAt(START));
    h.waits[0]?.ring();

    expect((await poll)?.turn_id).toBe(turn.turn_id);
    // Each look listened for itself and stopped once it was done.
    expect(h.waits.map((wait) => wait.signal.aborted)).toEqual([true, true]);
  });

  test("a turn queued while the poll is looking still wakes it", async () => {
    const base = createMemoryConversationTurnQueue();
    const turn = queued();
    let looks = 0;
    const h = heard({
      queue: {
        ...base,
        lease: async (input) => {
          const taken = await base.lease(input);
          looks += 1;
          if (looks === 1) {
            // Queued and told right after the look, before the poll waits.
            await base.enqueue(turn, entryAt(START));
            for (const wait of h.waits) wait.ring();
          }
          return taken;
        },
      },
    });

    // No sleep is ended here: only the notice can bring the second look.
    expect(
      (await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 20_000 }))
        ?.turn_id,
    ).toBe(turn.turn_id);
    expect(looks).toBe(2);
  });

  test("it looks again at the queue's next timed change, at the fallback at the latest, and as a poll would when that time is already due", async () => {
    for (const [timed, waitMs, slept] of [
      // The fallback is always running; a sooner time runs beside it.
      [new Date(START.getTime() + 1_000), 20_000, [5_000, 1_000]],
      [new Date(START.getTime() + 60_000), 20_000, [5_000]],
      [new Date(START.getTime() + 10), 20_000, [5_000, 10]],
      [START, 20_000, [5_000, 250]],
      [new Date(START.getTime() - 1_000), 20_000, [5_000, 250]],
      [null, 20_000, [5_000]],
      // Never past the poll's own wait.
      [new Date(START.getTime() + 1_000), 100, [100]],
    ] as const) {
      const h = heard({ timed: () => timed });
      const stop = new AbortController();
      const poll = h.turns.nextTurn({
        runtimeId: runtimeA,
        waitMs,
        stop: stop.signal,
      });
      await looked();
      expect(h.sleeps.map((sleep) => sleep.ms)).toEqual([...slept]);
      // A stop ends the wait itself, not only the next look.
      stop.abort();
      expect(await poll).toBeNull();
    }
  });

  test("a notice, a stop or the fallback ends the wait though the queue never says its next timed change", async () => {
    for (const end of ["notice", "stop", "fallback"] as const) {
      const base = createMemoryConversationTurnQueue();
      const turn = queued();
      const h = heard({
        // The queue never answers.
        queue: { ...base, nextTimedChange: () => new Promise(() => {}) },
      });
      const stop = new AbortController();
      const poll = h.turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 20_000,
        stop: stop.signal,
      });
      await looked();
      expect(h.sleeps.map((sleep) => sleep.ms)).toEqual([5_000]);
      if (end === "notice") {
        await base.enqueue(turn, entryAt(START));
        h.waits[0]?.ring();
        expect((await poll)?.turn_id).toBe(turn.turn_id);
        continue;
      }
      if (end === "fallback") {
        h.sleeps[0]?.end();
        await looked();
        // It looked again, and waits again.
        expect(h.waits).toHaveLength(2);
      }
      stop.abort();
      expect(await poll).toBeNull();
    }
  });

  test("a failing timed change lookup fails the poll that still waits, and means nothing to one already told", async () => {
    const failing = heard({
      queue: {
        ...createMemoryConversationTurnQueue(),
        nextTimedChange: async () => {
          throw new Error("database is gone");
        },
      },
    });
    await expect(
      failing.turns.nextTurn({ runtimeId: runtimeA, waitMs: 20_000 }),
    ).rejects.toThrow("database is gone");

    const base = createMemoryConversationTurnQueue();
    const turn = queued();
    let fail = (_error: Error) => {};
    const told = heard({
      queue: {
        ...base,
        nextTimedChange: () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      },
    });
    const poll = told.turns.nextTurn({ runtimeId: runtimeA, waitMs: 20_000 });
    await looked();
    await base.enqueue(turn, entryAt(START));
    told.waits[0]?.ring();
    expect((await poll)?.turn_id).toBe(turn.turn_id);
    // Left unhandled, this rejection would fail the run.
    fail(new Error("too late to matter"));
    await looked();
  });

  test("a stop ends the wait of the service's own sleep, and leaves no timer behind", async () => {
    const stop = new AbortController();
    const turns = createConversationRuntimeTurns({
      queue: createMemoryConversationTurnQueue(),
      wakeup: {
        listening: true,
        wait: (signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          }),
      },
    });
    const started = performance.now();
    const poll = turns.nextTurn({
      runtimeId: runtimeA,
      waitMs: 20_000,
      stop: stop.signal,
    });
    await looked();
    stop.abort();
    expect(await poll).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("while no notice arrives it polls as it did without one", async () => {
    const h = heard({ listening: false, timed: () => START });
    const stop = new AbortController();
    const poll = h.turns.nextTurn({
      runtimeId: runtimeA,
      waitMs: 20_000,
      stop: stop.signal,
    });
    await looked();
    expect(h.waits).toEqual([]);
    expect(h.sleeps.map((sleep) => sleep.ms)).toEqual([250]);
    stop.abort();
    h.sleeps[0]?.end();
    expect(await poll).toBeNull();
  });

  test("a poll whose caller left leases nothing more: the turn queued as it left stays queued for the next runtime's poll", async () => {
    const h = heard();
    const left = new AbortController();
    const poll = h.turns.nextTurn({
      runtimeId: runtimeA,
      waitMs: 20_000,
      stop: left.signal,
    });
    await looked();
    const turn = queued();
    await h.turns.queue.enqueue(turn, entryAt(START));
    // The notice and the leaving together: a mention just as the runtime
    // goes down.
    h.waits[0]?.ring();
    left.abort();
    expect(await poll).toBeNull();
    expect(await h.turns.queue.outcome(turn.turn_id, START)).toBe("pending");

    // A poll that arrives after its caller left looks at nothing either.
    expect(
      await h.turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 20_000,
        stop: left.signal,
      }),
    ).toBeNull();
    const runtimeB = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    expect(
      (await h.turns.nextTurn({ runtimeId: runtimeB, waitMs: 0 }))?.turn_id,
    ).toBe(turn.turn_id);
  });

  test("neither attempt of a mention goes to a poll whose runtime left, as both once did (over five minutes without an answer)", async () => {
    let clock = START.getTime();
    const at = () => new Date(clock);
    const h = heard({ now: at });
    const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
    const runtimeB = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    const runtimeC = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    const queuedAsItLeaves = async (
      runtimeId: typeof runtimeA,
      turn: QueuedConversationTurn,
      attempt: number,
    ) => {
      const left = new AbortController();
      const poll = h.turns.nextTurn({
        runtimeId,
        waitMs: 20_000,
        stop: left.signal,
      });
      await looked();
      await h.turns.queue.enqueue(turn, { ...entryAt(at()), inputId, attempt });
      h.waits.at(-1)?.ring();
      left.abort();
      expect(await poll).toBeNull();
      expect(await h.turns.queue.outcome(turn.turn_id, at())).toBe("pending");
    };

    const first = queued();
    await queuedAsItLeaves(runtimeA, first, 1);
    // A runtime that takes it and dies holding it: that lease runs out.
    expect(
      (await h.turns.nextTurn({ runtimeId: runtimeB, waitMs: 0 }))?.turn_id,
    ).toBe(first.turn_id);
    clock += CONVERSATION_TURN_LEASE_MS;
    expect(await h.turns.queue.outcome(first.turn_id, at())).toEqual({
      outcome: "failed",
      reason: "lease_expired",
    });

    const second = queued(first);
    await queuedAsItLeaves(runtimeB, second, 2);
    expect(
      (await h.turns.nextTurn({ runtimeId: runtimeC, waitMs: 0 }))?.turn_id,
    ).toBe(second.turn_id);
  });
});
