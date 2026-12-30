// What a conversation's turn is given of a package update's words, whichever
// way: it is told of that work, and what it opens is closed to guests.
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
import type { ConversationTurnId } from "@werft-ai/contracts";
import { createTalkRecordTool } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordUpdateSession } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { goesOnFromUpdate } from "../sessions/index.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import { createPostgresTalkRecordStore } from "./context-fragments.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { takeWords, worksReadBy } from "./work-reads.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let dm: Awaited<ReturnType<typeof world.person>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  dm = await world.person();
});

const store = () => createPostgresConversationReadToolStore(db);
const closed = (sessionId: string, told: string[] | null) =>
  db
    .update(schema.sessions)
    .set({ closedToGuests: true, toldChannelIds: told })
    .where(eq(schema.sessions.id, sessionId));
const markOf = async (sessionId: string) => {
  const [row] = await db
    .select({
      closed: schema.sessions.closedToGuests,
      told: schema.sessions.toldChannelIds,
    })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  return [row?.closed, row?.told];
};

/** A thread's work, which updates a repository's packages where `update`. */
async function threadWork(
  update = true,
  told: string[] | null = [],
  alone = false,
) {
  // In a direct message of its own, one is told of no other.
  const thread = await work.askedFor(
    alone ? await world.person() : dm,
    "look into it",
  );
  await closed(thread.sessionId, told);
  if (update) await updates(thread.sessionId);
  await work.ended(thread.sessionId, 1, "lib 2.3.0 is held");
  return thread;
}
const updates = async (sessionId: string) =>
  recordUpdateSession(
    db,
    sessionId,
    await packagesRepository(db, `app-${randomUUID()}`),
  );

/** A turn that is told of none of the DM's threads itself. */
const plainTurn = async () => (await dm.writeInSlack("go on")).turnId;
const toldOf = (turnId: ConversationTurnId, workId: string) =>
  takeWords(db, { turnId }, { sessions: [workId] });

/** A post of the agent's in another channel, as `of` wrote it. */
async function postBy(
  of: { sessionId: string } | { turnId: ConversationTurnId },
) {
  const place = {
    teamId: world.teamId,
    channelId: `C0${randomUUID().slice(0, 8).toUpperCase()}`,
    ts: world.nextTs(),
  };
  await db.insert(schema.slackOutbox).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    slackAppId: world.slackAppId,
    installationId: world.installationId,
    kind: "reply",
    channelId: place.channelId,
    threadTs: place.ts,
    sessionId: "sessionId" in of ? of.sessionId : null,
    body: { text: "lib 2.3.0 is held" },
    dedupeKey:
      "turnId" in of ? `conversation_reply:${of.turnId}` : randomUUID(),
    status: "sent",
    slackTs: place.ts,
  });
  return { inputId: null, place };
}

describe("[보안] a direct message's turn given what a thread's work came to", () => {
  test.each([
    ["a package update", true, [true, []]],
    ["another channel's work closed to guests", false, [false, null]],
  ] as const)("where that is %s", async (_, update, mark) => {
    await threadWork(update, update ? [] : ["C0OTHER"]);
    const { turnId } = await dm.writeOnWeb("make a plan of that");
    await dm.askedForWork(turnId);
    expect((await worksReadBy(db, turnId))?.closed ?? false).toBe(update);
    await db
      .update(schema.conversationTurns)
      .set({
        taskDraft: { goal: "Plan it", doneWhen: "planned", repository: null },
      } as never)
      .where(eq(schema.conversationTurns.id, turnId));
    expect(await work.effects(dm).spawn(turnId)).toBe("opened");
    const [opened] = await db
      .select({ id: schema.conversationTurnSessions.sessionId })
      .from(schema.conversationTurnSessions)
      .where(eq(schema.conversationTurnSessions.turnId, turnId));
    expect(await markOf(opened?.id ?? "")).toEqual([...mark] as never);
  });
});

describe("[보안] a turn that reads what was made of a package update is told of that too", () => {
  test("in the answers of earlier turns", async () => {
    const { sessionId } = await threadWork();
    const [told, other] = [await plainTurn(), await plainTurn()];
    await toldOf(told, sessionId);
    const reads = async (answers: ConversationTurnId[]) => {
      const turnId = await plainTurn();
      expect(await store().addDirectSources(turnId, [], [], answers)).toBe(
        true,
      );
      return worksReadBy(db, turnId);
    };
    expect(await reads([other])).toBeNull();
    expect(await reads([other, told])).toEqual({ channels: [], closed: true });
  });

  test("in a post of its session, or of a turn told of it", async () => {
    const { sessionId } = await threadWork();
    const told = await plainTurn();
    await toldOf(told, sessionId);
    const other = await postBy({ turnId: await plainTurn() });
    for (const post of [
      await postBy({ sessionId }),
      await postBy({ turnId: told }),
    ]) {
      const [turnId, next] = [await plainTurn(), await plainTurn()];
      await store().addDirectSources(next, [other], []);
      expect(await worksReadBy(db, next)).toBeNull();
      await store().addDirectSources(turnId, [other, post], []);
      expect(await worksReadBy(db, turnId)).toEqual({
        channels: [],
        closed: true,
      });
    }
  });

  test("in the direct message's record", async () => {
    const { sessionId } = await threadWork();
    const before = await dm.writeOnWeb("is it held?");
    await toldOf(before.turnId, sessionId);
    await dm.decided(before.turnId, "It is.");
    const turnId = await plainTurn();
    const turn = await store().toolTurn(turnId);
    if (turn === null) throw new Error("no turn");
    const answered = await createTalkRecordTool({
      turns: { ...store(), admit: async () => ({ outcome: "admitted", turn }) },
      record: createPostgresTalkRecordStore(db),
      postTexts: { texts: async () => new Map() },
    }).call({
      runtimeId: "runtime" as never,
      turnId,
      leaseId: randomUUID() as never,
      args: {},
    });
    expect(JSON.stringify(answered)).toContain("It is.");
    expect(await worksReadBy(db, turnId)).toEqual({
      channels: [],
      closed: true,
    });
  });
});

describe("[보안] whose words close to guests whoever takes them", () => {
  /** Whether a turn that takes the words of the session is told of it. */
  const closes = async (sessionId: string) => {
    const turnId = await plainTurn();
    await toldOf(turnId, sessionId);
    return (await worksReadBy(db, turnId))?.closed ?? false;
  };

  test("a session closed to them for a package update, or for no channel, and no other", async () => {
    const [update, unnamed, channel, unknown] = [
      await threadWork(true, ["C0OTHER"], true),
      await threadWork(false, [], true),
      await threadWork(false, ["C0OTHER"], true),
      await threadWork(false, null, true),
    ];
    expect([
      await closes(update.sessionId),
      await closes(unnamed.sessionId),
      await closes(channel.sessionId),
      await closes(unknown.sessionId),
    ]).toEqual([true, true, false, false]);
    // It is asked of the session as it stands.
    await db
      .update(schema.sessions)
      .set({ closedToGuests: false, toldChannelIds: null })
      .where(eq(schema.sessions.id, update.sessionId));
    expect(await closes(update.sessionId)).toBe(false);
  });

  test("one opened from a conversation that was told of an update by then", async () => {
    const early = await threadWork(false, ["C0OTHER"]);
    const { sessionId } = await threadWork(true, [], true);
    const { turnId } = await dm.writeOnWeb("make a plan of that");
    await toldOf(turnId, sessionId);
    await dm.askedForWork(turnId);
    await work.effects(dm).spawn(turnId);
    const [opened] = await db
      .select({ id: schema.conversationTurnSessions.sessionId })
      .from(schema.conversationTurnSessions)
      .where(eq(schema.conversationTurnSessions.turnId, turnId));
    const id = opened?.id ?? "";
    await closed(id, ["C0OTHER"]);
    expect([await closes(id), await closes(early.sessionId)]).toEqual([
      true,
      false,
    ]);
    expect(await goesOnFromUpdate(db, id)).toBe(true);
  });
});

test("[보안] a list of titles and states closes what is made of it, and is no word of the update", async () => {
  const { sessionId } = await threadWork();
  const told = await plainTurn();
  const list = {
    id: sessionId,
    channels: [],
    sources: [],
    staysPrivate: false,
  };
  const { createPostgresWorkReadStore } = await import("../index.ts");
  const reads = createPostgresWorkReadStore(db);
  await reads.keepForTurn(told, [{ ...list, statusOnly: true }]);
  const wordsOf = async (turnId: ConversationTurnId) => {
    const [row] = await db
      .select({ words: schema.agentWorkReads.toldWords })
      .from(schema.agentWorkReads)
      .where(eq(schema.agentWorkReads.turnId, turnId));
    return row?.words;
  };
  const next = await plainTurn();
  await takeWords(db, { turnId: next }, { sessions: [], turns: [told] });
  expect((await worksReadBy(db, next))?.closed).toBe(true);
  expect([await wordsOf(told), await wordsOf(next)]).toEqual([false, false]);
  // Once its words are told, a list after them takes nothing back.
  await reads.keepForTurn(told, [list]);
  await reads.keepForTurn(told, [{ ...list, statusOnly: true }]);
  expect(await wordsOf(told)).toBe(true);
});
