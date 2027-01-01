import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agentHandoffs,
  createPostgresHandoffReader,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSlackSourceMarkStore,
  type Database,
  events,
  handoffMessages,
  sessions,
  turns,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { seedSessionCleanup } from "@werft-ai/db/testing/session-cleanups";
import {
  type Caller,
  createSessionHandoffService,
  createSessionShareService,
  HAND_OFF_TOOL,
  READ_HANDOFFS_TOOL,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { approvalWait } from "../testing/approval-wait.ts";
import {
  callTool,
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffWorld,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
  storeOf,
} from "../testing/handoffs.ts";

/** What people read of the work agents handed each other, each as they may see it. */

let client: PGlite;
let db: Database;
let world: HandoffWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
}, 60_000);

const pass = () => passOf(db, world.sessions).runOnce();

const read = (sessionId: SessionId, caller: Caller = world.asker) =>
  createSessionHandoffService({
    authorization: databasePolicy(db),
    handoffs: createPostgresHandoffReader(db),
  }).listHandoffs(caller, sessionId);

const given = async (caller?: Caller) => {
  const [one] = (await read(world.giverSessionId, caller)).given;
  if (one === undefined) throw new Error("nothing was handed on");
  return one;
};

/** A member who may use both agents. */
async function colleague(): Promise<Caller> {
  const one = await person(db, world.workspaceId, "member");
  await joinFixtureTeam(db, world.workspaceId, idOf(one));
  return one;
}

const share = (
  to:
    | "workspace"
    | "private"
    | { scope: "people"; user_ids: ReturnType<typeof idOf>[] },
) =>
  createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(
    world.asker,
    world.giverSessionId,
    typeof to === "string" ? { scope: to } : to,
  );

describe("the session that handed work on", () => {
  test("shows it from before its session opens to its end, with what was said and what it cost", async () => {
    const id = await handIn(db, world);
    expect(await read(world.giverSessionId)).toMatchObject({
      session_id: world.giverSessionId,
      received: null,
      given: [
        {
          id,
          state: "opening",
          end_reason: null,
          readable: true,
          title: "The numbers of the third quarter",
          giver: {
            agent_id: world.giver.agentId,
            session_id: world.giverSessionId,
            turn_id: "1",
          },
          receiver: { agent_id: world.receiver.agentId, session: null },
          ended_at: null,
          message_count: 1,
          messages: [
            { kind: "request", text: "Add up the third quarter's sales." },
          ],
        },
      ],
    });

    await pass();
    const sessionId = await receiverSessionOf(db, id);
    await db
      .update(sessions)
      .set({ costUsd: 0.41 })
      .where(eq(sessions.id, sessionId));
    await endLastTurn(db, sessionId, "completed", { result: "Sales are 950." });
    await pass();
    const done = await given();
    expect(done).toMatchObject({
      state: "ended",
      end_reason: "done",
      receiver: { session: { id: sessionId, cost_usd: "0.410000" } },
      message_count: 2,
    });
    expect(done.ended_at).not.toBeNull();
    expect(done.messages?.map(({ kind, text }) => [kind, text])).toEqual([
      ["request", "Add up the third quarter's sales."],
      ["result", "Sales are 950."],
    ]);
  });

  test("the audit log says who had which agent hand it on, from which session and to whom, once", async () => {
    const key = randomUUID();
    const request = { text: "Add up the third quarter's sales.", key };
    const id = await handIn(db, world, { request });
    expect(await handIn(db, world, { request })).toBe(id);
    const { items } = await schema
      .createPostgresAuditLogReader(db)
      .page(world.workspaceId, { action: "hand_off_work" }, undefined, 10);
    expect(items).toEqual([
      expect.objectContaining({
        actor: expect.objectContaining({
          user_id: idOf(world.asker),
          agent_id: world.giver.agentId,
        }),
        target: { kind: "session", id: world.giverSessionId },
      }),
    ]);
    const [written] = await db
      .select()
      .from(schema.receipts)
      .where(
        and(
          eq(schema.receipts.ownerId, world.workspaceId),
          eq(schema.receipts.operation, "hand_off_work"),
        ),
      );
    expect(written?.result).toEqual({
      agent_id: world.giver.agentId,
      handoff_id: id,
      receiver_agent_id: world.receiver.agentId,
    });
  });

  test("lists several in the order they were handed on", async () => {
    const ids = [await handIn(db, world), await handIn(db, world)];
    expect(
      (await read(world.giverSessionId)).given.map(({ id }) => id),
    ).toEqual(ids);
  });

  test("tells whoever cannot see the receiver's session only who wrote and how often", async () => {
    const id = await handIn(db, world);
    await pass();
    const other = await colleague();
    await share("workspace");
    expect(await given(other)).toMatchObject({
      readable: true,
      receiver: { session: { id: await receiverSessionOf(db, id) } },
    });

    await makeReceiverPrivate(db, world);
    const withheld = await given(other);
    expect(withheld).toMatchObject({
      id,
      state: "working",
      readable: false,
      title: null,
      receiver: { agent_id: world.receiver.agentId, session: null },
      message_count: 1,
      messages: null,
    });
    expect(JSON.stringify(withheld)).not.toContain("quarter");
  });

  test("[보안] says that it waits for a person, and to one who cannot see its session nothing of for what", async () => {
    const id = await handIn(db, world);
    await pass();
    const other = await colleague();
    await share("workspace");
    expect(await given(other)).not.toHaveProperty("waits_for_person");

    await approvalWait(db, await receiverSessionOf(db, id));
    expect(await given()).toMatchObject({ waits_for_person: true });
    await makeReceiverPrivate(db, world);
    const withheld = await given(other);
    expect(withheld).toMatchObject({
      waits_for_person: true,
      readable: false,
      receiver: { session: null },
      messages: null,
    });
    expect(JSON.stringify(withheld)).not.toMatch(/Bash|the-old-report/);
  });

  test("[보안] names either agent, by id or name, only to those told of it", async () => {
    const { workspaceId, giver, receiver, giverSessionId } = world;
    const id = await handIn(db, world);
    await pass();
    const receiverSessionId = await receiverSessionOf(db, id);
    // Of no team the agents are or were in.
    const other = await person(db, workspaceId, "member");
    await share({ scope: "people", user_ids: [idOf(other)] });
    const viewer = { userId: idOf(other), apiKeyId: null, agentIds: [] };
    const received = async () =>
      (
        await createPostgresHandoffReader(db).ofSession(
          receiverSessionId,
          viewer,
        )
      ).received;
    const named = (agentId: string) => ({ agent_id: agentId, name: "release" });
    const hidden = { agent_id: null, name: null, agent_hidden: true };
    expect((await given(other)).receiver).toMatchObject(
      named(receiver.agentId),
    );
    expect((await received())?.giver).toMatchObject(named(giver.agentId));

    await makeReceiverPrivate(db, world);
    expect(await given(other)).toMatchObject({
      giver: named(giver.agentId),
      receiver: { ...hidden, session: null },
    });
    expect(JSON.stringify(await read(giverSessionId, other))).not.toContain(
      receiver.agentId,
    );

    await makeReceiverPrivate(db, { workspaceId, receiver: giver });
    expect((await received())?.giver).toMatchObject(hidden);
    expect(JSON.stringify(await received())).not.toContain(giver.agentId);
  });

  test("is refused to whoever may not read it", async () => {
    await handIn(db, world);
    await share("private");
    const refused = await read(world.giverSessionId, await colleague()).catch(
      (error) => error,
    );
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused.code).toBe("NOT_FOUND");
  });

  test("keeps the message with no words once the post it came from is deleted", async () => {
    const post = {
      team_id: "T0HANDS",
      channel_id: "C0HANDS",
      ts: "1792800000.000100",
    };
    const id = await handIn(db, world);
    await db
      .update(handoffMessages)
      .set({ sources: { direct: [post], inherited: [] } })
      .where(eq(handoffMessages.handoffId, id));
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: world.workspaceId,
      teamId: post.team_id,
      channelId: post.channel_id,
      ts: post.ts,
      at: new Date(),
    });
    expect(await given()).toMatchObject({
      readable: true,
      title: null,
      message_count: 1,
      messages: [{ kind: "request", text: null }],
    });
  });
});

describe("[보안] the giver's own turns and events", () => {
  const RESULT = "Sales are 950.";
  const PLAN = "Look at the books of the north first.";
  const PAGE = { limit: 100, maxBytes: 1_000_000 };

  /** Handed on by a call, done, and its result taken by a turn of the giver's. */
  async function told() {
    const { giverSessionId } = world;
    const call = await callTool(db, world, giverSessionId, HAND_OFF_TOOL, {
      agent_id: world.receiver.agentId,
      title: "The numbers",
      request: PLAN,
    });
    expect(call.isError).toBe(false);
    await callEvents("hand", HAND_OFF_TOOL, { request: PLAN }, call.text);
    await endLastTurn(db, giverSessionId, "completed", { result: "I asked." });
    await pass();
    const [row] = await db
      .select({ id: agentHandoffs.id })
      .from(agentHandoffs)
      .where(eq(agentHandoffs.giverSessionId, giverSessionId));
    if (row === undefined) throw new Error("nothing was handed on");
    const receiverSessionId = await receiverSessionOf(db, row.id);
    await endLastTurn(db, receiverSessionId, "completed", { result: RESULT });
    await pass();
    await callEvents("read", READ_HANDOFFS_TOOL, {}, RESULT);
    await callEvents("other", "Read", { file_path: "a.md" }, "the notes");
  }

  /** The events of one tool call of the giver's last turn, as a worker sends them. */
  async function callEvents(
    id: string,
    name: string,
    input: Record<string, unknown>,
    content: string,
  ) {
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, world.giverSessionId))
      .orderBy(desc(turns.sequence))
      .limit(1);
    const event = {
      sessionId: world.giverSessionId,
      turnId: turn?.id ?? null,
      attemptId: `attempt-${randomUUID()}`,
    };
    const tool = `mcp__werft__${name}`;
    await db.insert(events).values([
      {
        ...event,
        type: "tool_use",
        sourceSequence: 1,
        payload: {
          type: "assistant",
          tool_call: { id, name: name === "Read" ? name : tool, input },
        },
      },
      {
        ...event,
        type: "tool_result",
        sourceSequence: 2,
        payload: {
          tool_result: { tool_call_id: id, text: content, is_error: false },
        },
      },
    ]);
  }

  const readBy = async (caller: Caller) => {
    const { giverSessionId, sessions: service } = world;
    const { items } = await service.listTurns(caller, giverSessionId, {
      limit: 50,
    });
    const one = await service.getTurn(caller, giverSessionId, "2");
    const page = await service.readEvents(caller, giverSessionId, PAGE);
    return { items, one, page: JSON.stringify(page.items) };
  };

  test("hold the words of the work for whoever sees the session that did it", async () => {
    await share("workspace");
    await told();
    const { items, one, page } = await readBy(await colleague());
    expect(items.at(-1)?.message).toContain(RESULT);
    expect(items.at(-1)).not.toHaveProperty("message_withheld");
    expect(one.message).toContain(RESULT);
    expect(page).toContain(RESULT);
    expect(page).toContain(PLAN);
  });

  test("hold none of them for one who does not, and all else", async () => {
    await share("workspace");
    await told();
    await makeReceiverPrivate(db, world);
    for (const caller of [await colleague(), world.asker]) {
      const { items, one, page } = await readBy(caller);
      expect(JSON.stringify(items)).not.toContain(RESULT);
      expect(items.at(-1)).toMatchObject({
        message: "",
        message_withheld: true,
      });
      expect(one).toMatchObject({ message: "", message_withheld: true });
      expect(items.at(0)?.message).toBe("Get the numbers and a plan.");
      expect(page).not.toContain(RESULT);
      expect(page).not.toContain(PLAN);
      // What it did apart from the work is there, and that it called at all.
      expect(page).toContain("the notes");
      expect(page).toContain(READ_HANDOFFS_TOOL);
    }
  });

  test("hold none of them in a turn that runs that one again either", async () => {
    await share("workspace");
    await told();
    await makeReceiverPrivate(db, world);
    const [last] = await db
      .select()
      .from(turns)
      .where(eq(turns.sessionId, world.giverSessionId))
      .orderBy(desc(turns.sequence))
      .limit(1);
    if (last === undefined) throw new Error("the giver has no turn");
    const { id: _id, ...row } = last;
    const { via: _via, ...own } = last.requesterAuth as Record<string, unknown>;
    await db
      .insert(turns)
      .values({ ...row, sequence: last.sequence + 1, requesterAuth: own });
    const { items } = await readBy(await colleague());
    expect(items).toHaveLength(3);
    expect(JSON.stringify(items)).not.toContain(RESULT);
  });

  test("withhold a result whose call the page does not have", async () => {
    await share("workspace");
    await told();
    await makeReceiverPrivate(db, world);
    const { giverSessionId, sessions: service } = world;
    const caller = await colleague();
    const all = await service.readEvents(caller, giverSessionId, PAGE);
    const read = all.items.find((item) =>
      JSON.stringify(item).includes(READ_HANDOFFS_TOOL),
    );
    if (read === undefined) throw new Error("the call is not on the page");
    const rest = await service.readEvents(caller, giverSessionId, {
      ...PAGE,
      after: read.id,
    });
    expect(rest.items[0]?.event).toBe("tool_result");
    expect(JSON.stringify(rest.items)).not.toContain(RESULT);
    expect(JSON.stringify(rest.items)).toContain("the notes");
  });

  test("withhold a result whose call is nowhere to be read", async () => {
    await share("workspace");
    await told();
    await makeReceiverPrivate(db, world);
    const { giverSessionId, sessions: service } = world;
    await db
      .delete(events)
      .where(
        and(eq(events.sessionId, giverSessionId), eq(events.type, "tool_use")),
      );
    const { items } = await service.readEvents(
      await colleague(),
      giverSessionId,
      PAGE,
    );
    expect(items.some(({ event }) => event === "tool_result")).toBe(true);
    expect(JSON.stringify(items)).not.toContain(RESULT);
  });

  test("hold none of them once the session that did it is cleaned up", async () => {
    await share("workspace");
    await told();
    const [done] = await db
      .select({ sessionId: agentHandoffs.receiverSessionId })
      .from(agentHandoffs)
      .where(eq(agentHandoffs.giverSessionId, world.giverSessionId));
    if (done?.sessionId == null) throw new Error("no session was opened");
    await seedSessionCleanup(db, {
      sessionId: done.sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    const { items, page } = await readBy(world.asker);
    expect(items.at(-1)).toMatchObject({ message: "", message_withheld: true });
    expect(page).not.toContain(RESULT);
    expect(await given()).toMatchObject({
      readable: false,
      receiver: { session: null },
      messages: null,
    });
  });

  test("withhold a tool's event that says of no call, and nothing that is of no tool", async () => {
    await share("workspace");
    await told();
    await makeReceiverPrivate(db, world);
    const { giverSessionId, sessions: service } = world;
    const caller = await colleague();
    const before = await service.readEvents(caller, giverSessionId, PAGE);
    const of = (type: string, sourceSequence: number, payload: object) => ({
      sessionId: giverSessionId,
      attemptId: "attempt",
      type,
      sourceSequence,
      payload: { type: "assistant", ...payload },
    });
    await db
      .insert(events)
      .values([
        of("assistant", 1, { text: "I look at it." }),
        of("tool_use", 2, { note: RESULT }),
        of("tool_result", 3, { note: RESULT }),
      ]);
    const after = async (id: string | undefined) => {
      if (id === undefined) throw new Error("no event to read on from");
      const page = { ...PAGE, after: id };
      return (await service.readEvents(caller, giverSessionId, page)).items;
    };
    const all = await after(before.items.at(-1)?.id);
    expect(all.map(({ event }) => event)).toEqual([
      "assistant",
      "tool_use",
      "tool_result",
    ]);
    expect(JSON.stringify(all)).toContain("I look at it.");
    expect(JSON.stringify(all)).not.toContain(RESULT);
    const tools = await after(all[0]?.id);
    expect(tools).toHaveLength(2);
    expect(JSON.stringify(tools)).not.toContain(RESULT);
  });

  test("are whole for a read that is nobody's", async () => {
    await told();
    await makeReceiverPrivate(db, world);
    const page = await createPostgresSessionReader(db).listTurns(
      world.workspaceId,
      world.giverSessionId,
      { limit: 50 },
    );
    if (page === null) throw new Error("the session is not there");
    expect(page.items.at(-1)?.message).toContain(RESULT);
  });
});

describe("the session that was handed work", () => {
  test("shows whose work it is and what was said, and nothing as handed on by it", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    await storeOf(db).ask(sessionId, {
      text: "Before or after returns?",
      key: randomUUID(),
    });
    await db
      .update(sessions)
      .set({ title: "Close the quarter" })
      .where(eq(sessions.id, world.giverSessionId));
    expect(await read(sessionId)).toMatchObject({
      session_id: sessionId,
      received: {
        id,
        state: "asking",
        giver: {
          agent_id: world.giver.agentId,
          session_id: world.giverSessionId,
          session_title: "Close the quarter",
        },
        messages: [
          { kind: "request" },
          { kind: "question", text: "Before or after returns?" },
        ],
      },
      given: [],
    });
  });

  test("its turns say an agent wrote them, and a person's do not", async () => {
    const id = await handIn(db, world);
    await pass();
    const byAgent = async (sessionId: SessionId) => {
      const { items } = await world.sessions.listTurns(world.asker, sessionId, {
        limit: 20,
      });
      return items.map((turn) => turn.requester?.by_agent);
    };
    expect(await byAgent(world.giverSessionId)).toEqual([undefined]);
    expect(await byAgent(await receiverSessionOf(db, id))).toEqual([true]);
  });
});
