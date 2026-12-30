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
import type {
  ConversationTurnId,
  SessionId,
  TaskProposalId,
} from "@werft-ai/contracts";
import { createTalkRecordTool } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkReadStore } from "../index.ts";
import { recordUpdateSession } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { goesOnFromUpdate } from "../sessions/index.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import { createPostgresTalkRecordStore } from "./context-fragments.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { createPostgresTaskProposalStore } from "./task-proposals.ts";
import { takeWords, updatesToldTo, worksReadBy } from "./work-reads.ts";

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
    expect((await updatesToldTo(db, turnId)) !== null).toBe(update);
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
    const [other, told] = [await plainTurn(), await plainTurn()];
    await toldOf(told, sessionId);
    const reads = async (answers: ConversationTurnId[]) => {
      const turnId = await plainTurn();
      expect(await store().addDirectSources(turnId, [], [], answers)).toBe(
        true,
      );
      return worksReadBy(db, turnId);
    };
    expect(await reads([other])).toBeNull();
    expect(await reads([other, told])).toEqual({ channels: [] });
  });

  test("in a post of its session, or of a turn told of it", async () => {
    const { sessionId } = await threadWork();
    const other = await postBy({ turnId: await plainTurn() });
    const told = await plainTurn();
    await toldOf(told, sessionId);
    for (const post of [
      await postBy({ sessionId }),
      await postBy({ turnId: told }),
    ]) {
      const [turnId, next] = [await plainTurn(), await plainTurn()];
      await store().addDirectSources(next, [other], []);
      expect(await worksReadBy(db, next)).toBeNull();
      await store().addDirectSources(turnId, [other, post], []);
      expect(await worksReadBy(db, turnId)).toEqual({ channels: [] });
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
    expect(await worksReadBy(db, turnId)).toEqual({ channels: [] });
  });
});

describe("[보안] whose words close to guests whoever takes them", () => {
  /** Whether a turn that takes the words of the session is told of it. */
  const closes = async (sessionId: string) => {
    const turnId = await plainTurn();
    await toldOf(turnId, sessionId);
    return (await worksReadBy(db, turnId)) !== null;
  };

  test("a session closed to them for a package update, and no other", async () => {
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
    ]).toEqual([true, false, false, false]);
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
  expect(await updatesToldTo(db, next)).toEqual({ channels: [] });
  expect([await wordsOf(told), await wordsOf(next)]).toEqual([false, false]);
  // Once its words are told, a list after them takes nothing back.
  await reads.keepForTurn(told, [list]);
  await reads.keepForTurn(told, [{ ...list, statusOnly: true }]);
  expect(await wordsOf(told)).toBe(true);
  // Told to one of two turns, they are told to whoever is given what both said.
  const [listed, both] = [await plainTurn(), await plainTurn()];
  await reads.keepForTurn(listed, [{ ...list, statusOnly: true }]);
  await takeWords(
    db,
    { turnId: both },
    { sessions: [], turns: [listed, told] },
  );
  expect(await wordsOf(both)).toBe(true);
});

describe("[보안] what a read was of", () => {
  const reads = () => createPostgresWorkReadStore(db);
  const told = (id: string, statusOnly?: true) => ({
    id,
    channels: [],
    sources: [],
    staysPrivate: false,
    ...(statusOnly && { statusOnly }),
  });
  const other = async () =>
    (await (await world.person()).writeInSlack("go on")).turnId;
  /** Whether each read of the turn is of an update, and in its words. */
  const kept = (turnId: ConversationTurnId) =>
    db
      .select({
        ofUpdate: schema.agentWorkReads.ofUpdate,
        words: schema.agentWorkReads.toldWords,
      })
      .from(schema.agentWorkReads)
      .where(eq(schema.agentWorkReads.turnId, turnId));

  test("stays as it was kept, and goes on so to whoever takes it, once the work no longer tells", async () => {
    const { sessionId } = await threadWork(false, [], true);
    const [first, next] = [await other(), await other()];
    await db.insert(schema.agentWorkReads).values({
      turnId: first,
      workId: sessionId,
      channelIds: [],
      ofUpdate: true,
    });
    await takeWords(db, { turnId: next }, { sessions: [], turns: [first] });
    expect(await kept(next)).toEqual([{ ofUpdate: true, words: true }]);
    await reads().keepForTurn(next, [told(sessionId, true)]);
    expect(await kept(next)).toEqual([{ ofUpdate: true, words: true }]);
  });

  test("is an update from when the work held one, whose words are those told since", async () => {
    const { sessionId } = await threadWork(false, [], true);
    const turnId = await other();
    await reads().keepForTurn(turnId, [told(sessionId)]);
    expect(await kept(turnId)).toEqual([{ ofUpdate: false, words: true }]);
    await updates(sessionId);
    await reads().keepForTurn(turnId, [told(sessionId, true)]);
    expect(await kept(turnId)).toEqual([{ ofUpdate: true, words: false }]);
  });

  test("holds no words of an update the work itself has only seen listed", async () => {
    const update = await threadWork(true, [], true);
    const { sessionId } = await threadWork(false, [], true);
    await db.insert(schema.agentWorkReads).values({
      sessionId: sessionId as SessionId,
      workId: update.sessionId,
      channelIds: [],
      ofUpdate: true,
      toldWords: false,
    });
    const turnId = await other();
    await reads().keepForTurn(turnId, [told(sessionId)]);
    expect(await kept(turnId)).toEqual([{ ofUpdate: true, words: false }]);
  });

  test("is of channels not all known once one it was taken from is not", async () => {
    const { sessionId } = await threadWork(true, [], true);
    const [known, unknown, next] = [
      await other(),
      await other(),
      await other(),
    ];
    for (const [turnId, channelIds] of [
      [known, ["C0KNOWN"]],
      [unknown, null],
    ] as const) {
      await db.insert(schema.agentWorkReads).values({
        turnId,
        workId: sessionId,
        channelIds: channelIds && [...channelIds],
        ofUpdate: true,
      });
    }
    await takeWords(
      db,
      { turnId: next },
      { sessions: [], turns: [known, unknown] },
    );
    expect(await updatesToldTo(db, next)).toEqual({ channels: null });
  });
});

describe("[보안] a turn of a topic holds what an earlier one of it was told", () => {
  test("whatever becomes of the update since, and none that came before or of another topic", async () => {
    const { sessionId } = await threadWork();
    const before = await plainTurn();
    const told = await plainTurn();
    await toldOf(told, sessionId);
    const after = await plainTurn();
    const elsewhere = (await (await world.person()).writeInSlack("hello"))
      .turnId;
    const holds = async () =>
      Promise.all(
        [before, told, after, elsewhere].map(
          async (turnId) => (await updatesToldTo(db, turnId)) !== null,
        ),
      );
    expect(await holds()).toEqual([false, true, true, false]);
    await db
      .update(schema.sessions)
      .set({ closedToGuests: false })
      .where(eq(schema.sessions.id, sessionId));
    expect(await holds()).toEqual([false, true, true, false]);
  });

  test("and so do a task its proposal starts, and a turn told of that proposal", async () => {
    const { sessionId } = await threadWork();
    await toldOf(await plainTurn(), sessionId);
    const { turnId, topicId } = await dm.writeInSlack("go on");
    const proposalId = randomUUID() as TaskProposalId;
    await db.insert(schema.taskProposals).values({
      id: proposalId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      conversationId: dm.conversationId,
      topicId,
      turnId,
      sourceTs: world.nextTs(),
      draft: { goal: "update lib", doneWhen: "updated", repository: null },
      state: "started",
      openedAt: new Date(),
      expiresAt: new Date(Date.now() + 3_600_000),
      startedAt: new Date(),
      startedByUserId: dm.userId,
    } as never);
    const reader = (await (await world.person()).writeInSlack("any ideas?"))
      .turnId;
    await createPostgresWorkReadStore(db).keepForTurn(reader, [
      { id: proposalId, channels: [], sources: [], staysPrivate: false },
    ]);
    expect(await updatesToldTo(db, reader)).toEqual({ channels: [] });

    const task = await threadWork(false, null, true);
    await db
      .update(schema.sessions)
      .set({ closedToGuests: false })
      .where(eq(schema.sessions.id, task.sessionId));
    expect(
      await createPostgresTaskProposalStore(db).recordSession({
        proposalId,
        agentId: world.agentId,
        sessionId: task.sessionId as SessionId,
      }),
    ).toBe(true);
    expect(await markOf(task.sessionId)).toEqual([true, []]);
    expect(await goesOnFromUpdate(db, task.sessionId)).toBe(true);
  });

  test("a read kept before what it was of was written down is asked of the work itself", async () => {
    const [update, other] = [
      await threadWork(true, [], true),
      await threadWork(false, ["C0OTHER"], true),
    ];
    for (const [workId, of] of [
      [update.sessionId, true],
      [other.sessionId, false],
    ] as const) {
      const turnId = await (await world.person())
        .writeInSlack("go on")
        .then((asked) => asked.turnId);
      await db
        .insert(schema.agentWorkReads)
        .values({ turnId, workId, channelIds: [] });
      expect((await updatesToldTo(db, turnId)) !== null).toBe(of);
    }
  });

  test("and what it says itself closes the session it is put in, a person's own words do not", async () => {
    const into = await work.askedFor(dm, "look into it");
    await work.ended(into.sessionId, 1, "done");
    const { sessionId } = await threadWork(true, [], true);
    await toldOf(await plainTurn(), sessionId);
    const caller = work.effects(dm).caller;
    for (const [wokenBy, mark] of [
      [undefined, [false, null]],
      [{ method: "follow_up", follow_up_id: randomUUID() }, [true, []]],
    ] as const) {
      const conversationTurnId = await plainTurn();
      await work.appendMessage(caller, into.sessionId, {
        idempotencyKey: `conversation_route:${conversationTurnId}`,
        conversationTurnId,
        body: { message: "look at lib 2.3.0 too", mode: "enqueue" },
        ...(wokenBy && { wokenBy }),
      } as never);
      expect(await markOf(into.sessionId)).toEqual([...mark] as never);
    }
  });
});
