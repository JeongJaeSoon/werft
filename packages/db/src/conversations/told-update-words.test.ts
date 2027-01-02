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
import {
  createTalkRecordTool,
  routineRunCaller,
  type SurfaceOutboxKind,
  surfaceOutboxFrom,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkReadStore } from "../index.ts";
import { recordUpdateSession } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { goesOnFromUpdate } from "../sessions/index.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import { inChannel, routineInput } from "../testing/routines.ts";
import { createPostgresTalkRecordStore } from "./context-fragments.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { POST_WRITERS } from "./post-writers.ts";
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

const UPDATE = { work_id: randomUUID(), channel_ids: [], told_words: true };

/** A look-around's run that `sessionId` did, and what it proposed. */
async function lookedAround(sessionId: string | null, told = false) {
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(
      { ...world, sessionId: "" },
      {
        kind: "look_around",
        sources: [{ id: randomUUID(), kind: "past_tasks" }],
        ...(told && { toldUpdates: [UPDATE] }),
      },
    ),
  );
  const [runId, proposalId] = [randomUUID(), randomUUID()];
  await db.insert(schema.routineRuns).values({
    id: runId,
    routineId: routine.id,
    scheduledAt: new Date(),
    state: "ended",
    endedAt: new Date(),
    sessionId,
    ...(sessionId !== null && { turnSequence: 1 }),
  });
  await db.insert(schema.taskProposals).values({
    id: proposalId as TaskProposalId,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    sourceKind: "look_around",
    routineRunId: runId,
    targetKey: `issue:${proposalId}`,
    draft: { goal: "update it", doneWhen: "done", repository: null },
    state: "open",
    expiresAt: new Date(Date.now() + 86_400_000),
  } as never);
  return { routineId: routine.id, runId, proposalId };
}

/** A post of the agent's in another channel, as `of` wrote it. */
async function postBy(
  of:
    | { sessionId: string }
    | { turnId: ConversationTurnId }
    | { kind: SurfaceOutboxKind; dedupeKey: string; body?: object },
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
    ...("kind" in of && {
      kind: of.kind,
      dedupeKey: of.dedupeKey,
      body: { text: "lib 2.3.0 is held", ...of.body } as never,
      ...(of.kind === "handoff_line" && { progressKey: randomUUID() }),
    }),
  });
  return { inputId: null, place };
}

describe("[보안] a direct message's turn given what a thread's work came to", () => {
  test.each([
    ["a package update", true, [true, []]],
    ["another channel's work closed to guests", false, [true, ["C0OTHER"]]],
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
    // The thread it opens is told what that came to, and is marked as it is.
    const [first] = await db
      .select({ told: schema.turns.talkBefore })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, opened?.id as never));
    expect(JSON.stringify(first?.told)).toContain("lib 2.3.0 is held");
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
      expect(
        await store().addDirectSources(turnId, [], [], false, answers),
      ).toBe(true);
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

  /** Whether a turn given the post is told of an update, read or found. */
  const tells = async (post: Awaited<ReturnType<typeof postBy>>) => {
    const asked = await Promise.all(
      [await world.person(), await world.person()].map((one) =>
        one.writeInSlack("go on"),
      ),
    );
    const [read, found] = asked.map(({ turnId }) => turnId);
    if (read === undefined || found === undefined) throw new Error("no turn");
    expect(await store().addDirectSources(read, [post], [])).toBe(true);
    expect(
      await store().keepUpdatesTold(found, {
        posts: [post.place],
      }),
    ).toBe(true);
    const told = [
      (await updatesToldTo(db, read)) !== null,
      (await updatesToldTo(db, found)) !== null,
    ];
    expect(told[0]).toBe(told[1] as boolean);
    // What a search found is kept nowhere.
    const [kept] = await db
      .select({ sources: schema.conversationTurns.sources })
      .from(schema.conversationTurns)
      .where(eq(schema.conversationTurns.id, found));
    expect(JSON.stringify(kept)).not.toContain(post.place.ts);
    return told[0];
  };

  test("in what a look-around put up, by the session of its run", async () => {
    const { sessionId } = await threadWork(true, [], true);
    const plain = await threadWork(false, [], true);
    const posts = async (from: string | null, told = false) => {
      const { runId, proposalId } = await lookedAround(from, told);
      return Promise.all(
        [
          ["look_around_proposal", `look_around_proposal:${proposalId}`],
          ["look_around_post", `look_around_post:${runId}`],
          ["look_around_post", `look_around_unread:${runId}`],
        ].map(async ([kind, dedupeKey]) =>
          tells(
            await postBy({ kind, dedupeKey } as Parameters<typeof postBy>[0]),
          ),
        ),
      );
    };
    // The line of places it could not read says nothing of what it did.
    expect(await posts(sessionId)).toEqual([true, true, false]);
    expect(await posts(plain.sessionId)).toEqual([false, false, false]);
    expect(await posts(null)).toEqual([false, false, false]);
    // Each names the routine, which may itself be made of an update.
    expect(await posts(null, true)).toEqual([true, true, true]);
  });

  test("in a line that names a routine made of one", async () => {
    const kind = "routine_notice";
    const lines = async (told: boolean) => {
      const { routineId, runId } = await lookedAround(null, told);
      return Promise.all(
        [
          { dedupeKey: `routine-run:${runId}` },
          { dedupeKey: `routine-run-down:${runId}` },
          { dedupeKey: `routine-run-held:${runId}` },
          { dedupeKey: `routine-paused:${runId}` },
          { dedupeKey: randomUUID(), body: { routine_id: routineId } },
          { dedupeKey: randomUUID(), body: { resume_routine_id: routineId } },
        ].map(async (line) => tells(await postBy({ kind, ...line }))),
      );
    };
    expect(await lines(true)).toEqual(Array(6).fill(true));
    expect(await lines(false)).toEqual(Array(6).fill(false));
  });

  test("in a hand-off's line, by who handed the work and by the sessions it shows", async () => {
    const { sessionId } = await threadWork(true, [], true);
    const plain = await threadWork(false, [], true);
    const told = (await (await world.person()).writeInSlack("go on")).turnId;
    await toldOf(told, sessionId);
    const line = async (
      giver: Partial<typeof schema.handoffLines.$inferInsert>,
    ) => {
      const id = randomUUID();
      await db
        .insert(schema.handoffLines)
        .values({ id, workspaceId: world.workspaceId, ...giver });
      const dedupeKey = `handoff_line:${id}:3`;
      return tells(await postBy({ kind: "handoff_line", dedupeKey }));
    };
    const turn = { giverTurnSequence: 1 };
    const from = (id: string) => ({ giverSessionId: id as SessionId, ...turn });
    expect(await line(from(sessionId))).toBe(true);
    expect(await line({ giverTurnId: told })).toBe(true);
    expect(
      await line({
        ...from(plain.sessionId),
        shown: [sessionId as SessionId],
      }),
    ).toBe(true);
    expect(await line({ giverTurnId: await plainTurn() })).toBe(false);
  });

  test("whatever kind of post an agent writes says who wrote it", () => {
    const kinds = Object.keys(POST_WRITERS) as SurfaceOutboxKind[];
    expect(
      kinds.filter(
        (kind) =>
          surfaceOutboxFrom({ kind, body: {} }) === "agent" &&
          POST_WRITERS[kind] === "werft",
      ),
    ).toEqual([]);
  });

  test("a turn that is over is told of none", async () => {
    const { turnId } = await dm.writeOnWeb("is it held?");
    await dm.decided(turnId, "It is.");
    const routineIds = [(await lookedAround(null, true)).routineId];
    const store_ = store();
    expect(await store_.keepUpdatesTold(turnId, { routineIds })).toBe(false);
    expect(await updatesToldTo(db, turnId)).toBeNull();
    const running = await plainTurn();
    expect(await store_.keepUpdatesTold(running, { routineIds })).toBe(true);
    expect(await updatesToldTo(db, running)).toEqual({ channels: [] });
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

describe("[보안] a routine's run holds the updates the routine was made of", () => {
  const runs = async (
    toldUpdates?: (typeof UPDATE)[],
    instructions = "check it",
  ) => {
    const routine = await createPostgresRoutineStore(db).create(
      routineInput(
        { ...world, sessionId: "" },
        { instructions, ...(toldUpdates && { toldUpdates }) },
      ),
    );
    return {
      routine,
      caller: routineRunCaller(
        inChannel(routine),
        { bindingId: randomUUID(), channelKind: null, ceiling: {} } as never,
        randomUUID(),
      ),
    };
  };
  const opened = async (caller: ReturnType<typeof routineRunCaller>) =>
    (
      await work.createSession(caller, {
        idempotencyKey: randomUUID(),
        body: { message: "check it" },
      } as never)
    ).session_id;

  test("in the session it opens and in one it goes on in, whose memory they are too", async () => {
    for (const [toldUpdates, holds] of [
      [[UPDATE], true],
      [undefined, false],
    ] as const) {
      const { caller } = await runs(toldUpdates && [...toldUpdates]);
      const into = await opened((await runs()).caller);
      expect(await markOf(into)).toEqual([false, null]);
      await work.appendMessage(caller, into, {
        idempotencyKey: randomUUID(),
        body: { message: "check it", mode: "enqueue" },
      } as never);
      for (const id of [await opened(caller), into]) {
        expect((await markOf(id))[0]).toBe(holds);
        expect(await goesOnFromUpdate(db, id)).toBe(holds);
      }
    }
  });

  test("and those the turns that read its channels were told of, for the run that is to start", async () => {
    const { sessionId } = await threadWork(true, [], true);
    const told = await plainTurn();
    await toldOf(told, sessionId);
    const { routine, caller } = await runs();
    const read = async (state: "open" | "ended") => {
      const runId = randomUUID();
      await db.insert(schema.routineRuns).values({
        id: runId,
        routineId: routine.id,
        scheduledAt: new Date(Date.now() + (state === "open" ? 1 : 2)),
        state,
        ...(state === "ended" && { endedAt: new Date() }),
      });
      await db.insert(schema.lookAroundChannels).values({
        runId,
        sourceId: randomUUID(),
        channelId: "C0WATCHED",
        turnId: told,
        state: "turn_queued",
      } as never);
    };
    await read("ended");
    const before = await opened(caller);
    expect([await goesOnFromUpdate(db, before)]).toEqual([false]);
    await read("open");
    const after = await opened(caller);
    expect(await markOf(after)).toEqual([true, []]);
    expect(await goesOnFromUpdate(db, after)).toBe(true);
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

  test("one made after it too, where that one is over first", async () => {
    const { sessionId } = await threadWork(true, [], true);
    const [over, first, told] = [
      await plainTurn(),
      await plainTurn(),
      await plainTurn(),
    ];
    await dm.decided(over, "Hello.");
    await toldOf(told, sessionId);
    const holds = async () =>
      Promise.all(
        [over, first].map(
          async (turnId) => (await updatesToldTo(db, turnId)) !== null,
        ),
      );
    // Its answer is not there to go on from yet.
    expect(await holds()).toEqual([false, false]);
    await dm.decided(told, "It is held.");
    expect(await holds()).toEqual([false, true]);
    await dm.decided(first, "As said.");
    expect(await holds()).toEqual([false, true]);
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
