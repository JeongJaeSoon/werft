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
  createPostgresHandoffReader,
  createPostgresSessionShareStore,
  createPostgresSlackSourceMarkStore,
  type Database,
  handoffMessages,
  sessions,
} from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  type Caller,
  createSessionHandoffService,
  createSessionShareService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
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
  db = drizzle(client, { schema }) as unknown as Database;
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

const share = (scope: "workspace" | "private") =>
  createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(world.asker, world.giverSessionId, { scope });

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
