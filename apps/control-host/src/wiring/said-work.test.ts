// Work stopped in words, over real stores and the policy the api judges by:
// what a session or a thread handed on, and the sessions a conversation began.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationId, SessionId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  FOLLOW_UP_CHANNEL,
  followUpHeld,
} from "@werft-ai/db/testing/follow-ups";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { seedSessionCleanup } from "@werft-ai/db/testing/session-cleanups";
import {
  type Caller,
  type ConversationToolTurn,
  type ConversationTurnAskers,
  conversationStopWorkTool,
  createInterruptService,
  createTurnPeople,
  workRunningInTurn,
  workToldInTurn,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffWorld,
  passOf,
  receiverSessionOf,
  storeOf,
} from "../testing/handoffs.ts";
import { threadHandoffs } from "../testing/thread-handoffs.ts";
import { type WokenTurnWorld, wokenTurnWorld } from "../testing/woken-turns.ts";
import { wireWorkFinding } from "./agent-status.ts";
import { saidWorkParts, wireWorkStops } from "./said-work.ts";

const logger = { info: () => {}, warn: () => {}, error: () => {} };

const stopsOn = (db: schema.Database) => {
  const authorization = databasePolicy(db);
  return wireWorkStops({
    db,
    authorization,
    interrupts: createInterruptService({
      authorization,
      store: schema.createPostgresTurnInterrupts(db, {
        logger: logger as never,
      }),
    }),
  });
};

const read = ({
  content,
  isError,
}: {
  content: { text: string }[];
  isError?: boolean;
}) => {
  const said = JSON.parse(content[0]?.text ?? "{}");
  return isError ? { refused: said.error.code } : said.state;
};

/** Has the session's last turn under way; its attempt. */
async function runs(db: schema.Database, sessionId: string): Promise<string> {
  const attemptId = `attempt-${randomUUID()}`;
  await db
    .update(schema.turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(eq(schema.turns.sessionId, sessionId as SessionId));
  return attemptId;
}

const interruptsOf = async (db: schema.Database, sessionId: string) =>
  (
    await db
      .select({ id: schema.controlIntents.id })
      .from(schema.controlIntents)
      .where(eq(schema.controlIntents.sessionId, sessionId as SessionId))
  ).length;

describe("stop_work in a session", () => {
  let db: schema.Database;
  let close: () => Promise<void>;
  let world: HandoffWorld;
  let attemptId: string;

  beforeAll(async () => {
    const client = await migratedPGlite();
    close = () => client.close();
    db = drizzle(client, { schema: tables }) as unknown as schema.Database;
    world = await handoffWorld(db);
    attemptId = await runs(db, world.giverSessionId);
  }, 60_000);
  afterAll(() => close());

  const parts = (cards: object = {}) =>
    saidWorkParts(
      { channelIdOf: async () => null },
      {
        db,
        authorization: databasePolicy(db),
        channelMembers: {} as never,
        startChannels: {} as never,
        appStore: {} as never,
        secrets: () => ({}) as never,
        slack: {} as never,
        logger,
        cards: cards as never,
        consoleOrigin: null,
        readers: { settle: async () => {} },
        handoffs: storeOf(db),
        stops: stopsOn(db),
      },
    );
  const tool = () => {
    const found = parts()
      .flatMap(({ tools }) => tools ?? [])
      .find(({ name }) => name === "stop_work");
    if (found === undefined) throw new Error("no such tool");
    return found;
  };
  const stop = async (id: string, over: Partial<{ sessionId: string }> = {}) =>
    read(
      await tool().call(
        { id },
        {
          sessionId: world.giverSessionId,
          attemptId,
          requestId: "r1",
          ...over,
        },
      ),
    );
  const pass = () => passOf(db, world.sessions).runOnce();
  const asker = (kind: string, id: string) =>
    db
      .update(schema.turns)
      .set({ requesterKind: kind, requesterId: id } as never)
      .where(eq(schema.turns.sessionId, world.giverSessionId));

  test("work that has not started ends there, and its giver is told that it was stopped", async () => {
    const id = await handIn(db, world);
    expect(await stop(id)).toBe("stopped");
    expect(await handoffRow(db, id)).toMatchObject({
      state: "ended",
      endReason: "stopped",
      endToldAt: null,
      receiverSessionId: null,
    });
    await pass();
    expect((await handoffRow(db, id)).receiverSessionId).toBeNull();
    expect(await stop(id)).toBe("over");
  }, 30_000);

  test("work under way is stopped as the console stops its session, and ends as stopped", async () => {
    const id = await handIn(db, world);
    await pass();
    const receiver = await receiverSessionOf(db, id);
    await runs(db, receiver);
    expect(await stop(id)).toBe("stopped");
    expect(await interruptsOf(db, receiver)).toBe(1);
    // Asked again in the same turn, it stops nothing more.
    expect(await stop(id)).toBe("stopped");
    expect(await interruptsOf(db, receiver)).toBe(1);
    await endLastTurn(db, receiver, "interrupted");
    await pass();
    expect(await handoffRow(db, id)).toMatchObject({
      state: "ended",
      endReason: "stopped",
    });
  }, 30_000);

  test("[보안] nobody's run, a stranger's words and work handed on elsewhere stop nothing", async () => {
    const id = await handIn(db, world);
    const elsewhere = await handoffWorld(db);
    const theirs = await handIn(db, elsewhere);
    expect(await stop(theirs)).toEqual({ refused: "not_found" });
    expect(await stop(randomUUID())).toEqual({ refused: "not_found" });
    try {
      await asker("routine", randomUUID());
      expect(await stop(id)).toEqual({ refused: "no_person_asked" });
      const stranger = idOf(await person(db, elsewhere.workspaceId, "member"));
      await asker("user", stranger);
      expect(await stop(id)).toEqual({ refused: expect.any(String) });
    } finally {
      await asker("user", idOf(world.asker));
    }
    expect((await handoffRow(db, id)).state).toBe("opening");
    expect((await handoffRow(db, theirs)).state).toBe("opening");
  }, 30_000);

  test("a turn a comment on GitHub asked for is offered none of these tools, a person's own each", async () => {
    const offered = async () => {
      const tools = parts().flatMap(({ tools: some }) => some ?? []);
      const call = { sessionId: world.giverSessionId, attemptId };
      const open = await Promise.all(
        tools.map(
          async ({ name, availableTo }) =>
            [name, await availableTo?.(call as never)] as const,
        ),
      );
      return open.flatMap(([name, available]) => (available ? [name] : []));
    };
    const own = await offered();
    expect(own).toContain("stop_work");
    expect(own).toContain("propose_routine");
    const [turn] = await db
      .select()
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, world.giverSessionId));
    if (turn === undefined) throw new Error("no turn");
    const mentionId = randomUUID();
    const asked = (values: object) =>
      db
        .update(schema.turns)
        .set(values as never)
        .where(eq(schema.turns.id, turn.id));
    try {
      await asked({
        requesterKind: "agent",
        requesterId: world.giver.agentId,
        requesterAuth: {
          method: "github_mention",
          mention_id: mentionId,
          root: {
            requester_kind: "user",
            requester_id: idOf(world.asker),
            requester_auth: turn.requesterAuth,
            via: [],
            mention_id: mentionId,
          },
        },
      });
      expect(await offered()).toEqual([]);
    } finally {
      const { requesterKind, requesterId, requesterAuth } = turn;
      await asked({ requesterKind, requesterId, requesterAuth });
    }
  }, 30_000);

  describe("[보안] a turn no person's new message started", () => {
    const giverTurns = () =>
      db
        .select()
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, world.giverSessionId))
        .orderBy(asc(schema.turns.sequence));
    /** Has that turn of the giver's session under way; its attempt. */
    async function begins(id: number, over: object = {}): Promise<string> {
      const attempt = `attempt-${randomUUID()}`;
      await db
        .update(schema.turns)
        .set({
          status: "running",
          attemptId: attempt,
          startedAt: new Date(),
          ...over,
        } as never)
        .where(eq(schema.turns.id, id));
      return attempt;
    }
    /** What each tool that stops work or puts up a routine's card answers. */
    async function answers(id: string, attempt: string) {
      const offered: unknown[] = [];
      const tools = parts({
        offer: async (_caller: unknown, request: unknown) => {
          offered.push(request);
          return { outcome: "refused", reason: "no_right" };
        },
      }).flatMap(({ tools: some }) => some ?? []);
      const said: Record<string, unknown> = {};
      for (const [name, args] of [
        ["stop_work", { id }],
        ["scheduled_work", { action: "stop", id: randomUUID() }],
        [
          "propose_routine",
          {
            name: "Weekly check",
            instructions: "Say which pull requests wait.",
            schedule: { kind: "weekly", days: [1], time: "09:00" },
            time_zone: "Asia/Seoul",
            results_in: "channel",
          },
        ],
      ] as const) {
        const tool = tools.find((one) => one.name === name);
        if (tool === undefined) throw new Error(`no ${name}`);
        said[name] = read(
          await tool.call(args, {
            sessionId: world.giverSessionId,
            attemptId: attempt,
            requestId: "r1",
          }),
        );
      }
      return { said, offered };
    }
    const REFUSED = {
      said: {
        stop_work: { refused: "no_person_asked" },
        scheduled_work: { refused: "no_person_asked" },
        propose_routine: { refused: "no_person_asked" },
      },
      offered: [],
    };
    const before = () => ({ world, attemptId });
    let kept: ReturnType<typeof before>;
    beforeEach(async () => {
      kept = before();
      world = await handoffWorld(db);
      attemptId = await runs(db, world.giverSessionId);
    });
    afterEach(() => {
      ({ world, attemptId } = kept);
    });

    test("an event it waited for: nothing is stopped and no card goes up", async () => {
      const id = await handIn(db, world);
      const [turn] = await giverTurns();
      if (turn === undefined) throw new Error("no turn");
      const woken = await begins(turn.id, {
        requesterKind: "agent",
        requesterId: world.giver.agentId,
        requesterAuth: {
          method: "wait",
          wait_id: randomUUID(),
          root: {
            requester_kind: "user",
            requester_id: idOf(world.asker),
            requester_auth: turn.requesterAuth,
            via: [],
          },
        },
      });
      expect(await answers(id, woken)).toEqual(REFUSED);
      expect((await handoffRow(db, id)).state).toBe("opening");
    }, 30_000);

    test("another agent's answer: nothing is stopped and no card goes up until the person writes again", async () => {
      const says = (message: string) =>
        world.sessions.appendMessage(world.asker, world.giverSessionId, {
          idempotencyKey: randomUUID(),
          body: { message, mode: "enqueue" },
        } as never);
      const last = async () => {
        const turn = (await giverTurns()).at(-1);
        if (turn === undefined) throw new Error("no turn");
        return turn;
      };
      const ends = (sessionId: SessionId, result: string) =>
        endLastTurn(db, sessionId, "completed", { result });
      const first = await handIn(db, world);
      await pass();
      await ends(world.giverSessionId, "I asked.");
      await says("Get the plan too.");
      await begins((await last()).id);
      const second = await handIn(db, world, {
        giver: {
          at: "session",
          sessionId: world.giverSessionId,
          turnSequence: 2,
        },
      } as never);
      await pass();
      await ends(world.giverSessionId, "I asked that too.");
      await ends(await receiverSessionOf(db, first), "It is 1,204.");
      await pass();
      await pass();
      const returned = await last();
      expect(returned.sequence).toBe(3);
      expect(await answers(second, await begins(returned.id))).toEqual(REFUSED);
      expect((await handoffRow(db, second)).endReason).toBeNull();

      await ends(world.giverSessionId, "The numbers are in.");
      await says("Stop the plan.");
      attemptId = await begins((await last()).id);
      expect(await stop(second)).toBe("stopped");
    }, 60_000);
  });

  test("[보안] a session doing work it was handed has no such tool", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const available = tool().availableTo;
    const at = { attemptId, requestId: "r1" };
    expect(await available?.({ sessionId, ...at })).toBe(false);
    expect(await available?.({ sessionId: world.giverSessionId, ...at })).toBe(
      true,
    );
  }, 30_000);
});

describe("stop_work in a conversation", () => {
  let w: WokenTurnWorld;
  let turns: ReturnType<typeof schema.createPostgresConversationReadToolStore>;
  let h: Awaited<ReturnType<typeof threadHandoffs>>;
  let maker: Caller;
  let member: Caller;
  let turn: ConversationToolTurn;

  beforeAll(async () => {
    w = await wokenTurnWorld(await migratedPGlite());
    turns = schema.createPostgresConversationReadToolStore(w.db);
    h = await threadHandoffs(w);
    const { workspaceId } = w.world;
    // In the channel, and managing nothing.
    maker = await person(w.db, workspaceId, "member");
    member = await person(w.db, workspaceId, "member");
    const { topicId } = await w.newThread();
    const { turnId } = await w.askedTurn(topicId);
    const found = await turns.toolTurn(turnId);
    if (found === null) throw new Error("no turn");
    turn = found;
  }, 60_000);
  afterAll(async () => {
    await w.client.close();
  });

  type Over = {
    turn?: Partial<ConversationToolTurn>;
    askers?: ConversationTurnAskers;
    askersOf?: () => Promise<ConversationTurnAskers>;
    inChannel?: boolean;
    standing?: "unlinked" | "unconfirmed";
  };
  const called = async (
    caller: Caller | null,
    id: string | null,
    over: Over = {},
  ) => {
    const at = {
      ...turn,
      ...(caller !== null && {
        requester: { kind: "user", id: idOf(caller) },
      }),
      ...over.turn,
    };
    const answer = async () =>
      over.inChannel === false ? ("not_member" as const) : ("member" as const);
    const store = {
      ...turns,
      askersOf:
        over.askersOf ??
        (async () => over.askers ?? ({ kind: "none" } as const)),
    };
    const people = createTurnPeople({
      store,
      door: { membership: answer, slackMembership: answer },
    });
    const work = {
      ...wireWorkFinding({
        db: w.db,
        events: schema.createPostgresSessionReader(w.db),
        consoleOrigin: null,
        readers: { settle: async () => {} },
        authorization: databasePolicy(w.db),
      }).deps,
      turns: store,
      people,
    };
    return conversationStopWorkTool({
      stops: stopsOn(w.db),
      turns: store,
      people,
      told: workToldInTurn(work),
      goesOn: workRunningInTurn(work),
      askerOf: async () => ({
        standing: over.standing ?? "confirmed",
        caller,
      }),
    }).call(id === null ? {} : { id }, { turn: at, requestId: "r1" });
  };
  const stop = async (...args: Parameters<typeof called>) =>
    read(await called(...args));

  /** A session `maker` had it start there, by that turn, at work. */
  async function began(
    scope: "workspace" | "private_channel" | "private",
    conversationId: string = turn.conversationId,
    turnId = turn.turnId,
  ) {
    const { session_id: sessionId } = await h.sessions.createSession(maker, {
      idempotencyKey: randomUUID(),
      body: { agent_id: w.world.agentId, message: "Fix the checkout test." },
      parentConversationId: conversationId as ConversationId,
      ...(scope === "workspace" ? {} : { shareScope: scope }),
    });
    const [session] = await w.db
      .select({ ownerId: schema.sessions.ownerId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId as SessionId));
    await w.db
      .insert(schema.sessionShares)
      .values({
        sessionId,
        ownerId: session?.ownerId ?? "",
        workspaceId: w.world.workspaceId,
        scope,
      } as never)
      .onConflictDoUpdate({
        target: schema.sessionShares.sessionId,
        set: { scope },
      });
    await w.db
      .insert(schema.conversationTurnSessions)
      .values({ turnId, sessionId: sessionId as SessionId });
    await runs(w.db, sessionId);
    return sessionId;
  }

  /** Another public channel, whose work they see. */
  const anotherChannel = async () => {
    if (turn.place.kind !== "channel") throw new Error("no channel");
    const { id } = await schema
      .createPostgresConversationStore(w.db)
      .findOrCreateConversation({
        kind: "channel",
        workspaceId: w.world.workspaceId,
        agentId: w.world.agentId,
        teamId: turn.place.teamId,
        channelId: "C0ELSEWHERE",
      });
    await w.client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, listen,
         ceiling_actions, ceiling_disclosure, status)
       SELECT gen_random_uuid(), workspace_id, agent_id, surface,
         installation_id, 'C0ELSEWHERE', 'public_channel', mode, listen,
         ceiling_actions, ceiling_disclosure, status
       FROM surface_bindings WHERE agent_id = $1 LIMIT 1
       ON CONFLICT DO NOTHING`,
      [w.world.agentId],
    );
    return id;
  };

  describe("[보안] a task started in another thread", () => {
    type At = { conversationId: string; topicId: string };
    /** Has Slack say just now who reads the channel. */
    async function readBy(kind: "member" | "guest") {
      const now = new Date();
      const { installationId } = w.place;
      await w.db
        .insert(schema.slackChannelMemberCache)
        .values({
          installationId,
          channelId: FOLLOW_UP_CHANNEL,
          memberIds: ["U0READER"],
          fetchedAt: now,
        })
        .onConflictDoNothing();
      await w.db
        .insert(schema.slackPeopleReads)
        .values({ installationId, readAt: now })
        .onConflictDoNothing();
      await w.db
        .insert(schema.slackPeopleKinds)
        .values({ installationId, slackUserId: "U0READER", kind, seenAt: now })
        .onConflictDoUpdate({
          target: [
            schema.slackPeopleKinds.installationId,
            schema.slackPeopleKinds.slackUserId,
          ],
          set: { kind },
        });
    }
    beforeAll(async () => {
      await readBy("member");
      await w.db
        .update(schema.surfaceBindings)
        .set({ externalSharedAt: new Date() })
        .where(eq(schema.surfaceBindings.agentId, w.world.agentId));
    });
    /** The person's next message in the thread, and the turn it starts. */
    async function says(at: At, caller: Caller = maker) {
      const turnId = randomUUID() as ConversationToolTurn["turnId"];
      await w.db.insert(schema.conversationTurns).values({
        id: turnId,
        workspaceId: w.world.workspaceId,
        agentId: w.world.agentId,
        conversationId: at.conversationId,
        topicId: at.topicId,
        origin: "m2",
        state: "running",
        requesterKind: "user",
        requesterId: idOf(caller),
      } as never);
      await followUpHeld(w.db, turnId);
      const found = await turns.toolTurn(turnId);
      if (found === null) throw new Error("no turn");
      return found;
    }
    const ends = (
      { turnId }: ConversationToolTurn,
      over: Partial<typeof schema.conversationTurns.$inferInsert> = {},
    ) =>
      w.db
        .update(schema.conversationTurns)
        .set({
          state: "decided",
          decision: "reply",
          answerText: "Is it the checkout test?",
          endedAt: new Date(),
          ...over,
        })
        .where(eq(schema.conversationTurns.id, turnId));
    const thread = async (): Promise<At> => ({
      conversationId: turn.conversationId,
      topicId: (await w.newThread()).topicId,
    });
    const stopIn = (at: ConversationToolTurn, id: string, caller = maker) =>
      stop(caller, id, { turn: at });

    test("is asked about by name first, and stopped once the person answers", async () => {
      const id = await began("workspace");
      await w.db
        .update(schema.sessions)
        .set({ title: "Checkout test", titleSource: "user" })
        .where(eq(schema.sessions.id, id as SessionId));
      const at = await thread();
      const first = await says(at);
      const asked = await called(maker, id, { turn: first });
      expect(JSON.parse(asked.content[0]?.text ?? "")).toEqual({
        state: "ask_first",
        note: expect.stringContaining("Nothing is stopped yet"),
        title: "Checkout test",
        request: "Fix the checkout test.",
        started_at: expect.any(String),
      });
      // Called again before they can have answered.
      expect(await stopIn(first, id)).toBe("ask_first");
      expect(await interruptsOf(w.db, id)).toBe(0);
      await ends(first);
      expect(await stopIn(await says(at), id)).toBe("stopped");
      expect(await interruptsOf(w.db, id)).toBe(1);
    }, 60_000);

    describe("with none named", () => {
      const titled = async (title: string) => {
        const id = await began("workspace");
        await w.db
          .update(schema.sessions)
          .set({ title, titleSource: "user" })
          .where(eq(schema.sessions.id, id as SessionId));
        return id;
      };
      type Found = { id: string; title: string | null };
      const which = async (caller: Caller, at: ConversationToolTurn) => {
        const answer = await called(caller, null, { turn: at });
        const told = JSON.parse(answer.content[0]?.text ?? "") as {
          state: string;
          this_thread?: Found[];
          handed_on?: { id: string }[];
          other_threads?: Found[];
        };
        const titles = (works: Found[] = []) =>
          works.map(({ title }) => title).sort();
        return {
          text: JSON.stringify(answer),
          state: told.state,
          here: titles(told.this_thread),
          own: (told.this_thread ?? []).map(({ id }) => id),
          handed: (told.handed_on ?? []).map(({ id }) => id),
          elsewhere: titles(told.other_threads),
        };
      };
      // What the tests above left at work is no part of these.
      beforeEach(async () => {
        await w.db
          .update(schema.sessions)
          .set({ admissionState: "closed" } as never)
          .where(eq(schema.sessions.workspaceId, w.world.workspaceId));
      });

      test("one of another thread is named, asked about, and stopped once the person says so", async () => {
        const id = await titled("Counting");
        const at = await thread();
        const first = await says(at);
        expect(await which(maker, first)).toMatchObject({
          state: "ask_which",
          here: [],
          elsewhere: ["Counting"],
        });
        expect(await stopIn(first, id)).toBe("ask_first");
        expect(await interruptsOf(w.db, id)).toBe(0);
        await ends(first);
        expect(await stopIn(await says(at), id)).toBe("stopped");
        expect(await interruptsOf(w.db, id)).toBe(1);
      }, 60_000);

      test("every one that goes on is named, the thread's own apart", async () => {
        const first = await titled("Counting");
        const second = await titled("Weekly report");
        const at = await says(await thread());
        const own = await began("workspace", at.conversationId, at.turnId);
        expect(await which(maker, at)).toMatchObject({
          here: ["Fix the checkout test."],
          elsewhere: ["Counting", "Weekly report"],
        });
        expect(await stopIn(at, own)).toBe("stopped");
        for (const id of [first, second]) {
          expect(await interruptsOf(w.db, id)).toBe(0);
        }
      }, 60_000);

      test("one the person does not see is neither named nor counted", async () => {
        const unseen = await began("private");
        const at = await says(await thread(), member);
        const alone = await which(member, at);
        expect(alone.state).toBe("none_found");
        expect(alone.text).not.toContain("checkout");

        await titled("Counting");
        const beside = await which(member, at);
        expect(beside.elsewhere).toEqual(["Counting"]);
        expect(beside.text).not.toContain(unseen);
      }, 60_000);

      test("one begun in another channel is not named, though they see it", async () => {
        const there = await began("workspace", await anotherChannel());
        const told = await which(maker, await says(await thread()));
        expect(told.state).toBe("none_found");
        expect(told.text).not.toContain(there);
      }, 60_000);

      /** What the turn is kept as having read. */
      const readIn = async ({ turnId }: ConversationToolTurn) => {
        const permits = await w.client.query<{ read_internal: boolean }>(
          "SELECT read_internal FROM conversation_turn_permits WHERE turn_id = $1",
          [turnId],
        );
        const reads = await w.client.query<{ work_id: string }>(
          "SELECT work_id FROM agent_work_reads WHERE turn_id = $1",
          [turnId],
        );
        return {
          internal: permits.rows.map((row) => row.read_internal),
          works: reads.rows.map((row) => row.work_id).sort(),
        };
      };

      test("every one it names is kept as read by the turn, and none where it names none", async () => {
        const there = [await titled("Counting"), await titled("Weekly report")];
        const at = await says(await thread());
        const own = await began("workspace", at.conversationId, at.turnId);
        expect((await which(maker, at)).state).toBe("ask_which");
        expect(await readIn(at)).toEqual({
          internal: [true],
          works: [...there, own].sort(),
        });

        await readBy("guest");
        try {
          const shared = await says(await thread());
          expect((await which(maker, shared)).state).toBe("none_found");
          expect(await readIn(shared)).toEqual({
            internal: [false],
            works: [],
          });
        } finally {
          await readBy("member");
        }
      }, 60_000);

      test.each(["guest", "nobody knows who"] as const)(
        "the thread's own is listed and stopped where %s reads, and no other is told of",
        async (who) => {
          const other = await titled("Counting");
          const at = await says(await thread());
          const own = await began("workspace", at.conversationId, at.turnId);
          if (who === "guest") await readBy("guest");
          else await w.db.delete(schema.slackChannelMemberCache);
          try {
            const told = await which(maker, at);
            expect(told).toMatchObject({ state: "ask_which", elsewhere: [] });
            expect(told.own).toEqual([own]);
            expect(told.text).not.toContain("Counting");
            expect(told.text).not.toContain(other);
            expect(await stopIn(at, own)).toBe("stopped");
          } finally {
            await readBy("member");
          }
        },
        60_000,
      );

      test("one of the thread itself that only its person sees is not told of, nor is it said that nothing goes on", async () => {
        const at = await says(await thread());
        const own = await began("private", at.conversationId, at.turnId);
        const told = await which(maker, at);
        expect(told.state).toBe("none_found");
        expect(told.text).toContain("not that nothing goes on");
        expect(told.text).not.toContain(own);
      }, 60_000);

      test.each(["member", "guest"] as const)(
        "work handed on is listed in its own thread alone, until it ends, where a %s reads",
        async (who) => {
          const receiver = await h.receiver();
          const { topicId } = await w.newThread();
          const asked = await w.askedTurn(topicId);
          await h.within(asked.turnId, (held) => h.handOff(held, receiver));
          const id = (await h.given()).at(-1)?.id as string;
          const asker = {
            ...maker,
            actor: { ...maker.actor, userId: w.person.userId },
          } as Caller;
          const at = (await turns.toolTurn(
            asked.turnId,
          )) as ConversationToolTurn;
          await readBy(who);
          try {
            expect(await which(asker, at)).toMatchObject({
              state: "ask_which",
              handed: [id],
            });
            // At work still, it is none of the next thread's.
            expect((await which(maker, await says(await thread()))).state).toBe(
              "none_found",
            );
            expect(await stopIn(at, id, asker)).toBe("stopped");
            expect((await which(asker, at)).state).toBe("none_found");
          } finally {
            await readBy("member");
          }
        },
        60_000,
      );

      test("a turn it cannot tell whom it answers says that it was not looked up", async () => {
        await titled("Counting");
        const at = await says(await thread());
        let asked = 0;
        const askersOf = async () => {
          asked += 1;
          if (asked > 1) throw new Error("not read");
          return { kind: "none" } as const;
        };
        const answer = await called(maker, null, { turn: at, askersOf });
        expect(read(answer)).toBe("not_checked");
        expect(JSON.stringify(answer)).not.toContain("Counting");
      }, 60_000);

      test("nothing is told but to the one person who asks, as they are known", async () => {
        await titled("Counting");
        const at = await says(await thread());
        for (const over of [
          { standing: "unlinked" },
          { standing: "unconfirmed" },
          { askers: { kind: "others" } },
          { askers: { kind: "members", userIds: [idOf(member)] } },
        ] as Over[]) {
          const answer = await called(
            over.standing === undefined ? maker : null,
            null,
            { ...over, turn: { ...at, requester: turn.requester } },
          );
          expect(answer.isError).toBe(true);
          expect(JSON.stringify(answer)).not.toContain("Counting");
        }
        expect(await readIn(at)).toEqual({ internal: [false], works: [] });
      }, 60_000);

      test("nothing is named where a guest reads", async () => {
        await titled("Counting");
        await readBy("guest");
        try {
          const told = await which(maker, await says(await thread()));
          expect(told.state).toBe("none_found");
          expect(told.text).not.toContain("Counting");
        } finally {
          await readBy("member");
        }
      }, 60_000);
    });

    test("is asked about again unless it is that person's next message there, about that task", async () => {
      const id = await began("workspace");
      const other = await began("workspace");
      /** What the next call answers after `between` followed the question. */
      const after = async (
        between: (at: At, first: ConversationToolTurn) => Promise<unknown>,
        next: { caller?: Caller; id?: string; elsewhere?: true } = {},
      ) => {
        const at = await thread();
        const first = await says(at);
        expect(await stopIn(first, id)).toBe("ask_first");
        await between(at, first);
        const there = next.elsewhere ? await thread() : at;
        const by = next.caller ?? maker;
        return stopIn(await says(there, by), next.id ?? id, by);
      };
      const answered = async (_at: At, first: ConversationToolTurn) =>
        ends(first);
      expect(await after(answered, { caller: w.admin })).toBe("ask_first");
      expect(await after(answered, { id: other })).toBe("ask_first");
      expect(await after(answered, { elsewhere: true })).toBe("ask_first");
      // The question was never said.
      expect(
        await after((_at, first) =>
          ends(first, { decision: "no_reply", answerText: null }),
        ),
      ).toBe("ask_first");
      expect(
        await after((_at, first) => ends(first, { givenUpAt: new Date() })),
      ).toBe("ask_first");
      // Written before the question was.
      expect(
        await after((_at, first) =>
          ends(first, { endedAt: new Date(Date.now() + 60_000) }),
        ),
      ).toBe("ask_first");
      // They spoke of something else since.
      expect(
        await after(async (at, first) => {
          await ends(first);
          await ends(await says(at));
        }),
      ).toBe("ask_first");
      expect(await interruptsOf(w.db, id)).toBe(0);
      expect(await interruptsOf(w.db, other)).toBe(0);
    }, 60_000);

    test("is not said to be there to someone who does not see it", async () => {
      const id = await began("private");
      const first = await says(await thread(), member);
      const answer = await called(member, id, { turn: first });
      expect(read(answer)).toEqual({ refused: "not_found" });
      expect(JSON.stringify(answer)).not.toContain("checkout");
    }, 60_000);

    test("is not named where a guest reads, and is stopped from its own thread", async () => {
      const id = await began("workspace");
      await readBy("guest");
      try {
        const first = await says(await thread());
        expect(await stopIn(first, id)).toEqual({ refused: "not_found" });
        expect(await interruptsOf(w.db, id)).toBe(0);
        expect(await stop(maker, id)).toBe("stopped");
      } finally {
        await readBy("member");
      }
    }, 60_000);

    test("is asked about in a direct message too", async () => {
      const { id: conversationId } = await schema
        .createPostgresConversationStore(w.db)
        .findOrCreateConversation({
          kind: "dm",
          workspaceId: w.world.workspaceId,
          agentId: w.world.agentId,
          personUserId: idOf(maker),
        });
      const topic = async (): Promise<At> => {
        const topicId = randomUUID();
        await w.db.insert(schema.conversationTopics).values({
          id: topicId,
          workspaceId: w.world.workspaceId,
          agentId: w.world.agentId,
          conversationId,
          conversationKind: "dm",
        });
        return { conversationId, topicId };
      };
      const starts = await says(await topic());
      const id = await began("private", conversationId, starts.turnId);
      const at = await topic();
      const first = await says(at);
      expect(await stopIn(first, id)).toBe("ask_first");
      await ends(first);
      expect(await stopIn(await says(at), id)).toBe("stopped");
      const own = await began("private", conversationId, starts.turnId);
      expect(await stopIn(starts, own)).toBe("stopped");
    }, 60_000);

    test("is said to be over when it is, with nothing asked", async () => {
      const id = await began("workspace");
      await w.db
        .update(schema.sessions)
        .set({ admissionState: "closed" } as never)
        .where(eq(schema.sessions.id, id as SessionId));
      expect(await stopIn(await says(await thread()), id)).toBe("over");
    }, 60_000);
  });
  const PRIVATE = {
    place: {
      kind: "channel" as const,
      teamId: "T1",
      channelId: "C1",
      private: true,
    },
  };

  test("a public channel: whoever began it and the agent's owners stop it, another member only the answer under way", async () => {
    for (const [who, answer] of [
      [maker, "stopped"],
      [w.admin, "stopped"],
      [member, "answer_stopped"],
    ] as const) {
      const id = await began("workspace");
      expect(await stop(who, id)).toBe(answer);
      expect(await interruptsOf(w.db, id)).toBe(1);
    }
  }, 60_000);

  test("[보안] a private channel: those in it alone, and nobody else learns that it is there", async () => {
    const id = await began("private_channel");
    expect(await stop(maker, id, { turn: PRIVATE, inChannel: false })).toEqual({
      refused: "channel_member_unconfirmed",
    });
    // From the public channel's thread it is another's.
    expect(await stop(member, id)).toEqual({ refused: "not_found" });
    expect(await interruptsOf(w.db, id)).toBe(0);
  }, 60_000);

  test("[보안] a direct message: its own person's alone", async () => {
    const id = await began("private");
    const dm = (caller: Caller) => ({
      turn: { place: { kind: "dm" as const, personUserId: idOf(caller) } },
    });
    expect(await stop(member, id, dm(member))).toEqual({
      refused: "not_found",
    });
    expect(await stop(maker, id, dm(maker))).toBe("stopped");
    expect(await interruptsOf(w.db, id)).toBe(1);
  }, 60_000);

  test("one that is over already is said to be", async () => {
    const id = await began("workspace");
    await w.db
      .update(schema.sessions)
      .set({ admissionState: "closed" } as never)
      .where(eq(schema.sessions.id, id as SessionId));
    expect(await stop(maker, id)).toBe("over");
  }, 60_000);

  test("[보안] one begun in another conversation, and one there is not, are answered alike", async () => {
    const elsewhere = await anotherChannel();
    const other = await began("workspace", elsewhere);
    expect(await stop(maker, other)).toEqual({ refused: "not_found" });
    expect(await stop(maker, randomUUID())).toEqual({ refused: "not_found" });
    expect(await interruptsOf(w.db, other)).toBe(0);
    // It is theirs to stop where they began it.
    expect(
      await stop(maker, other, {
        turn: { conversationId: elsewhere as never },
      }),
    ).toBe("stopped");
  }, 60_000);

  test("[보안] one its thread no longer shows, or that was hidden, is not stopped there though it is the person's own", async () => {
    const kept = await began("private");
    expect(await stop(maker, kept)).toEqual({ refused: "not_found" });
    expect(await interruptsOf(w.db, kept)).toBe(0);
    const hidden = await began("workspace");
    await seedSessionCleanup(w.db, {
      sessionId: hidden,
      workspaceId: w.world.workspaceId,
      state: "deleted",
    });
    expect(await stop(maker, hidden)).toEqual({ refused: "not_found" });
    expect(await interruptsOf(w.db, hidden)).toBe(0);
  }, 60_000);

  test("[보안] an agent's own turn, other people's words and someone Werft does not know stop nothing", async () => {
    const id = await began("workspace");
    expect(
      await stop(maker, id, {
        turn: { requester: { kind: "agent", id: w.world.agentId } },
      }),
    ).toEqual({ refused: "no_person_asked" });
    for (const askers of [
      { kind: "members", userIds: [idOf(member)] },
      { kind: "others" },
    ] as const) {
      expect(await stop(maker, id, { askers })).toEqual({
        refused: "stop_for_one_person",
      });
    }
    for (const [standing, refused] of [
      ["unlinked", "account_not_linked"],
      ["unconfirmed", "requester_unconfirmed"],
    ] as const) {
      expect(await stop(null, id, { standing })).toEqual({ refused });
    }
    expect(await interruptsOf(w.db, id)).toBe(0);
  }, 60_000);

  test("[보안] work handed on from the thread, before it starts: whoever asked for it and the agent's managers, and no other", async () => {
    const receiver = await h.receiver();
    const handed = async () => {
      const { topicId } = await w.newThread();
      const asked = await w.askedTurn(topicId);
      await h.within(asked.turnId, (held) => h.handOff(held, receiver));
      const id = (await h.given()).at(-1)?.id;
      if (id === undefined) throw new Error("nothing was handed on");
      return { id, turn: { topicId } };
    };
    const one = await handed();
    expect(await stop(member, one.id, one)).toEqual({
      refused: "stop_not_theirs",
    });
    expect(await stop(w.admin, one.id)).toEqual({ refused: "not_found" });
    expect((await handoffRow(w.db, one.id)).state).toBe("opening");
    expect(await stop(w.admin, one.id, one)).toBe("stopped");
    const two = await handed();
    const asker = {
      ...maker,
      actor: { ...maker.actor, userId: w.person.userId },
    } as Caller;
    expect(await stop(asker, two.id, two)).toBe("stopped");
    expect(await stop(asker, two.id, two)).toBe("over");
  }, 60_000);
});
