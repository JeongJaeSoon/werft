import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationTurnId,
  HandoffId,
  SessionId,
} from "@werft-ai/contracts";
import { type StoredWork, sourceSetOf } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkReadStore } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/index.ts";
import * as schema from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { lockedTurnReadDeleted } from "./conversation-turns.ts";
import { updatesHeld, updatesToldTo, worksReadBy } from "./work-reads.ts";

const TEAM = "T0READS";
const OWN = "C0OWN";

describe("what an agent was told of its other work", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const conversationId = randomUUID();
  let agentId: string;
  let release: string;
  let asker: string;
  const store = () => createPostgresWorkReadStore(db);

  const told = (channels: string[] | null, over: Partial<StoredWork> = {}) => ({
    id: randomUUID(),
    channels,
    sources: [],
    staysPrivate: false,
    ...over,
  });

  beforeAll(async () => {
    client = await migratedPGlite();
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    release = await makeFixtureRelease(db, { workspaceId: ws });
    ({ agentId } = await releaseAgent(db, release));
    await db.insert(schema.conversations).values({
      id: conversationId,
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId: OWN,
    } as never);
    asker = idOf(await person(db, ws, "member"));
  }, 60_000);

  afterAll(() => client.close());

  async function conversationTurn(
    state: "running" | "no_decision",
    talk = conversationId,
  ) {
    const id = randomUUID() as ConversationTurnId;
    await db.insert(schema.conversationTurns).values({
      id,
      workspaceId: ws,
      agentId,
      conversationId: talk,
      topicId: randomUUID(),
      origin: "m2",
      state,
      requesterKind: "user",
      requesterId: asker,
      endedAt: state === "running" ? null : new Date(),
    } as never);
    return id;
  }

  async function running(
    session: Partial<typeof schema.sessions.$inferInsert> = {},
    turn: Partial<typeof schema.turns.$inferInsert> = {},
    scope = "private",
  ) {
    const [sessionId, attemptId] = [randomUUID(), randomUUID()];
    await db.insert(schema.sessions).values({
      id: sessionId,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: release,
      createdByUserId: asker,
      status: "running",
      ...session,
    } as never);
    await db
      .insert(schema.sessionShares)
      .values({ sessionId, ownerId: ws, workspaceId: ws, scope });
    await db.insert(schema.turns).values({
      sessionId,
      attemptId,
      sequence: 1,
      message: "What did you do last week?",
      status: "running",
      requesterKind: "user",
      requesterId: asker,
      ...turn,
    } as never);
    return { sessionId, attemptId };
  }
  /** One that updates a repository's packages, closed to guests. */
  async function updating(toldChannelIds: string[]) {
    const made = await running({
      closedToGuests: true,
      toldChannelIds,
    } as never);
    await db.insert(schema.packageUpdateSessions).values({
      sessionId: made.sessionId,
      repositoryId: "app",
    } as never);
    return made;
  }
  const channelsOf = async (sessionId: string) => {
    const [row] = await db
      .select({
        closed: schema.sessions.closedToGuests,
        channels: schema.sessions.toldChannelIds,
      })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    return [row?.closed, row?.channels];
  };

  test("a turn keeps each work once, with every channel it was told from, and none known once one is not", async () => {
    const turnId = await conversationTurn("running");
    expect(await worksReadBy(db, turnId)).toBeNull();
    const work = told(["C1"]);
    for (const [works, channels] of [
      [[work], ["C1"]],
      [
        [{ ...work, channels: ["C2"] }, told([])],
        ["C1", "C2"],
      ],
      [[told(null)], null],
    ] as const) {
      expect(await store().keepForTurn(turnId, works)).toBe(true);
      const read = await worksReadBy(db, turnId);
      expect(read?.channels?.sort() ?? null).toEqual(channels as never);
    }
    const rows = await db
      .select()
      .from(schema.agentWorkReads)
      .where(eq(schema.agentWorkReads.turnId, turnId));
    expect(rows).toHaveLength(3);
  });

  test("[보안] a turn whose list of sources was cut is held to the deletes of every channel once it was told of a work, and else to those it read", async () => {
    // A talk on the web alone, of someone with no Slack account linked.
    const webTalk = randomUUID();
    await db.insert(schema.conversations).values({
      id: webTalk,
      workspaceId: ws,
      agentId,
      kind: "dm",
      personUserId: asker,
    } as never);
    const heldTo = async (
      works: StoredWork[],
      deletedIn: string,
      talk = conversationId,
    ) => {
      const turnId = await conversationTurn("running", talk);
      await db
        .update(schema.conversationTurns)
        .set({ sources: { direct: [], inherited: [], overflow: true } })
        .where(eq(schema.conversationTurns.id, turnId));
      await store().keepForTurn(turnId, works);
      await db.insert(schema.deletedSources).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId: deletedIn,
        ts: "1700000000.000400",
        deletedAt: new Date(),
      } as never);
      const read = await db.transaction((tx) =>
        lockedTurnReadDeleted(tx, turnId),
      );
      await db.delete(schema.deletedSources);
      return read?.deleted;
    };
    expect(await heldTo([told(["C1"]) as StoredWork], "C2")).toBe(true);
    expect(await heldTo([told(null) as StoredWork], "C2")).toBe(true);
    expect(await heldTo([], "C2")).toBe(false);
    expect(await heldTo([], OWN)).toBe(true);
    expect(await heldTo([told(["C1"]) as StoredWork], "C2", webTalk)).toBe(
      true,
    );
    expect(await heldTo([], "C2", webTalk)).toBe(false);
  });

  test("[보안] a turn that ended keeps none, and says so", async () => {
    const turnId = await conversationTurn("no_decision");
    expect(await store().keepForTurn(turnId, [told(["C1"])])).toBe(false);
    expect(await worksReadBy(db, turnId)).toBeNull();
  });

  test("[보안] a session told of another channel's work goes where those there may read alone", async () => {
    const own = await running({
      parentConversationId: conversationId,
    } as never);
    expect(await store().keepForSession(own, [told([OWN])])).toBe(true);
    expect(await channelsOf(own.sessionId)).toEqual([false, null]);
    await store().keepForSession(own, [told([OWN, "C1"])]);
    await store().keepForSession(own, [told(["C2"])]);
    expect(await channelsOf(own.sessionId)).toEqual([true, ["C1", "C2"]]);
    await store().keepForSession(own, [told(null)]);
    expect(await channelsOf(own.sessionId)).toEqual([true, null]);
    // Once not all are known, one more that is does not make them so.
    await store().keepForSession(own, [told(["C3"])]);
    expect(await channelsOf(own.sessionId)).toEqual([true, null]);
  });

  test("[보안] so does one told of what an agent does at set times in other channels", async () => {
    const own = await running({
      parentConversationId: conversationId,
    } as never);
    const tell = (channels: string[], call = own) =>
      store().tellOfRoutines(call, { channels, closed: [] });
    expect(await tell([OWN])).toBe(true);
    expect(await channelsOf(own.sessionId)).toEqual([false, null]);
    expect(await tell([OWN, "C1"])).toBe(true);
    expect(await channelsOf(own.sessionId)).toEqual([true, ["C1"]]);
    // A run that is over is told nothing.
    expect(await tell(["C2"], { ...own, attemptId: randomUUID() })).toBe(false);
    expect(await channelsOf(own.sessionId)).toEqual([true, ["C1"]]);
  });

  test("[보안] one told of a routine no guest is to know of is closed to them, and holds its words", async () => {
    const own = await running({
      parentConversationId: conversationId,
    } as never);
    const { id: routineId } = await createPostgresRoutineStore(db).create({
      ...routineInput({
        workspaceId: ws,
        agentId,
        installationId: randomUUID(),
      } as never),
      toldUpdates: [
        { work_id: randomUUID(), channel_ids: [OWN], told_words: true },
      ],
    });
    const held = () => updatesHeld(db, { sessions: [own.sessionId] });
    expect(await held()).toEqual([]);
    expect(
      await store().tellOfRoutines(own, {
        channels: [OWN],
        closed: [routineId],
      }),
    ).toBe(true);
    expect((await channelsOf(own.sessionId))[0]).toBe(true);
    expect(await held()).not.toEqual([]);
  });

  test.each([
    ["no channel", []],
    ["its own channel", [OWN]],
    ["another channel", ["C1"]],
  ])(
    "[보안] what is told of a package update closed to guests that was told of %s is closed to them too",
    async (_, channels) => {
      const closed = await updating(channels);
      const open = await running();
      const elsewhere = channels.filter((channel) => channel !== OWN);
      const work = (of: typeof open, from: string[]) =>
        told(from, { id: of.sessionId });
      const at = { parentConversationId: conversationId } as never;

      const teller = await running(at);
      await store().keepForSession(teller, [work(open, [])]);
      expect(await channelsOf(teller.sessionId)).toEqual([false, null]);
      await store().keepForSession(teller, [
        work(open, []),
        work(closed, channels),
      ]);
      expect(await channelsOf(teller.sessionId)).toEqual([true, elsewhere]);
      // And so is one told of that session in turn.
      const next = await running();
      await store().keepForSession(next, [work(teller, elsewhere)]);
      expect(await channelsOf(next.sessionId)).toEqual([true, elsewhere]);

      const turnId = await conversationTurn("running");
      await store().keepForTurn(turnId, [work(open, [])]);
      expect(await worksReadBy(db, turnId)).toEqual({ channels: [] });
      expect(await updatesToldTo(db, turnId)).toBeNull();
      await store().keepForTurn(turnId, [work(closed, channels)]);
      expect(await worksReadBy(db, turnId)).toEqual({ channels });
      expect(await updatesToldTo(db, turnId)).toEqual({ channels });
    },
  );

  test.each([
    ["no channel", [], [false, null]],
    ["its own channel", [OWN], [false, null]],
    ["another channel", ["C1"], [true, ["C1"]]],
  ])(
    "what is told of other work closed to guests goes by its channels alone: %s",
    async (_, channels, mark) => {
      const closed = await running({
        closedToGuests: true,
        toldChannelIds: channels,
      } as never);
      const work = told(channels, { id: closed.sessionId });
      const teller = await running({
        parentConversationId: conversationId,
      } as never);
      await store().keepForSession(teller, [work]);
      expect(await channelsOf(teller.sessionId)).toEqual(mark as never);
      const turnId = await conversationTurn("running");
      await store().keepForTurn(turnId, [work]);
      expect(await updatesToldTo(db, turnId)).toBeNull();
    },
  );

  test("[보안] a session told of a package update keeps the channels it knew, and that it knew not all", async () => {
    const closed = await updating([]);
    const work = told([], { id: closed.sessionId });
    for (const toldChannelIds of [["C1"], null]) {
      const call = await running({
        closedToGuests: true,
        toldChannelIds,
      } as never);
      await store().keepForSession(call, [work]);
      expect(await channelsOf(call.sessionId)).toEqual([true, toldChannelIds]);
    }
  });

  test("[보안] a session told of work that stays its person's stays theirs too", async () => {
    const stays = async (sessionId: string) => {
      const [row] = await db
        .select({ staysPrivate: schema.sessions.staysPrivate })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      return row?.staysPrivate;
    };
    const call = await running();
    await store().keepForSession(call, [told([])]);
    expect(await stays(call.sessionId)).toBe(false);
    await store().keepForSession(call, [
      told([]),
      told([], { staysPrivate: true }),
    ]);
    expect(await stays(call.sessionId)).toBe(true);
    await store().keepForSession(call, [told([])]);
    expect(await stays(call.sessionId)).toBe(true);
  });

  test("[보안] nothing is kept, and no call told of, for a turn that is over, stopped or another attempt's", async () => {
    const over = await running({}, { status: "completed" });
    const closed = await running({ admissionState: "closed" });
    const other = { ...(await running()), attemptId: randomUUID() };
    for (const call of [over, closed, other]) {
      expect(await store().callingTurn(call)).toBeNull();
      expect(await store().keepForSession(call, [told(["C1"])])).toBe(false);
      expect(await channelsOf(call.sessionId)).toEqual([false, null]);
    }
  });

  test("the posts a work rests on are the asking turn's too", async () => {
    const call = await running();
    const post = { team_id: TEAM, channel_id: "C1", ts: "1700000000.000300" };
    await store().keepForSession(call, [
      told(["C1"], { sources: [{ direct: [post], inherited: [] }, null] }),
    ]);
    const [turn] = await db
      .select({ sources: schema.turns.sources })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, call.sessionId));
    // As read: whose posts they are asked for nothing here.
    expect(sourceSetOf(turn?.sources).direct).toMatchObject([
      { place: { ts: post.ts }, read: true },
    ]);
  });

  test("[보안] the asking turn's list is cut once a work it is told of has a cut one, though it names nothing", async () => {
    const call = await running();
    const overflow = async () => {
      const [turn] = await db
        .select({ sources: schema.turns.sources })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, call.sessionId));
      return sourceSetOf(turn?.sources).overflow;
    };
    const uncut = { direct: [], inherited: [] };
    await store().keepForSession(call, [told(["C1"], { sources: [uncut] })]);
    expect(await overflow()).toBe(false);
    await store().keepForSession(call, [
      told(["C1"], { sources: [{ ...uncut, overflow: true }] }),
    ]);
    expect(await overflow()).toBe(true);
  });

  test("the calling turn is known by who asked it and who reads its session", async () => {
    const call = await running();
    expect(await store().callingTurn(call)).toEqual({
      workspaceId: ws,
      agentId,
      audiences: [expect.objectContaining({ kind: "person", userId: asker })],
      elsewhere: [],
      askers: [asker],
      spoken: false,
      handed: false,
      sequence: 1,
    });
    const routine = await running(
      {},
      { requesterKind: "routine", requesterId: randomUUID() },
    );
    expect((await store().callingTurn(routine))?.askers).toEqual([]);
  });

  test("[보안] a turn is spoken for only by a person's own new message", async () => {
    const web = { method: "web_session" };
    const spoken = async (turn: object) =>
      (await store().callingTurn(await running({}, turn as never)))?.spoken;
    expect(await spoken({ sentByPerson: true, requesterAuth: web })).toBe(true);
    // Handed on to the session from their mention or DM.
    expect(await spoken({ fromPersonMessage: true })).toBe(true);
    expect(
      await spoken({
        fromPersonMessage: true,
        requesterAuth: { ...web, via: [{ agent_id: agentId }] },
      }),
    ).toBe(false);
    // Started by their taking a message out.
    expect(
      await spoken({
        sentByPerson: true,
        requesterAuth: { ...web, undoes: 1 },
      }),
    ).toBe(false);
    expect(await spoken({ sentByPerson: true, requesterKind: "agent" })).toBe(
      false,
    );
    expect(await spoken({ requesterAuth: web })).toBe(false);
  });

  test("[보안] a turn someone not known to be of the company asked is read by no one known", async () => {
    const call = await running({}, {
      requesterKind: "slack_user",
      requesterId: "U0NOBODY",
      requesterAuth: { method: "slack_link" },
    } as never);
    expect((await store().callingTurn(call))?.audiences).toContainEqual({
      kind: "unknown",
    });
  });

  test("[보안] a session doing work it was handed is read by those of the one that handed it too", async () => {
    const giver = await running({}, {}, "people");
    const receiver = await running({
      handedFromSessionId: giver.sessionId,
    } as never);
    const read = await store().callingTurn(receiver);
    expect(read?.audiences.map(({ kind }) => kind)).toEqual([
      "person",
      "members",
    ]);
    expect(read?.elsewhere.map(({ kind }) => kind)).toEqual(["members"]);
  });

  test("[보안] a session is open to a place only while all who read there may open it", async () => {
    const installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: "A0READS",
      teamId: TEAM,
      botUserId: "U0READS",
      status: "verified",
      verifiedAt: new Date(),
    });
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: OWN,
      surfaceKind: "public_channel",
      mode: "on",
      listen: "free",
      status: "ready",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      externalSharedAt: new Date(),
    });
    await client.query(
      `WITH there AS (INSERT INTO slack_channel_member_cache
          (installation_id, channel_id, member_ids, fetched_at)
          VALUES ($1, $2, ARRAY['U0ONE'], now())),
        kinds AS (INSERT INTO slack_people_kinds
          (installation_id, slack_user_id, kind, seen_at)
          VALUES ($1, 'U0ONE', 'member', now()))
      INSERT INTO slack_people_reads (installation_id, read_at)
        VALUES ($1, now())`,
      [installationId, OWN],
    );
    const at = { parentConversationId: conversationId } as never;
    const shown = await running(at, {}, "workspace");
    const narrowed = await running(at, {}, "private");
    const here = { slackTeamId: TEAM, channelId: OWN };
    const viewer = (userId: string) => ({
      userId,
      apiKeyId: null,
      agentIds: [agentId],
      privateChannels: [],
    });
    const other = idOf(await person(db, ws, "member"));
    const channel = { kind: "workspace", ...here } as const;
    const alone = (userId: string) =>
      ({ kind: "person", userId, teamId: null }) as const;
    for (const [audiences, viewers, open] of [
      [[channel], [], [true, false]],
      // Whoever asked may open it, and the rest of the channel may not.
      [[channel], [viewer(asker)], [true, false]],
      [[alone(asker)], [viewer(asker)], [true, true]],
      [[alone(other)], [viewer(other)], [true, false]],
      [[alone(asker)], [viewer(asker), viewer(other)], [true, false]],
      [[{ kind: "shared_channel", ...here }], [], [false, false]],
      [[channel, { kind: "unknown" }], [viewer(asker)], [false, false]],
      [[], [viewer(asker)], [false, false]],
    ] as const) {
      const place = { workspaceId: ws, agentId, audiences, viewers };
      expect([
        await store().openTo(place, shown.sessionId),
        await store().openTo(place, narrowed.sessionId),
      ]).toEqual([...open]);
    }
    // Its channel reads the narrowed one's answers too, past its own reader.
    const read = await store().callingTurn(narrowed);
    expect(read?.elsewhere).toEqual([expect.objectContaining(here)]);
    expect(read?.audiences).toEqual([
      expect.objectContaining(alone(asker)),
      ...(read?.elsewhere ?? []),
    ]);
    expect(
      await store().openTo(
        { workspaceId: ws, agentId, audiences: [channel], viewers: [] },
        randomUUID(),
      ),
    ).toBe(false);
  });

  test("[보안] work another agent handed on is known as such, given by a session or in a conversation", async () => {
    const giver = await running();
    for (const from of [
      { giverSessionId: giver.sessionId as SessionId, giverTurnSequence: 1 },
      {
        giverTopicId: randomUUID(),
        giverTurnId: randomUUID(),
        giverSourceTs: "100.0",
        conversationId,
      },
    ]) {
      const receiver = await running();
      await db.insert(schema.agentHandoffs).values({
        id: randomUUID() as HandoffId,
        workspaceId: ws,
        giverAgentId: randomUUID(),
        receiverAgentId: agentId,
        sendKey: randomUUID(),
        askedByUserId: asker,
        personWroteAt: new Date(),
        receiverSessionId: receiver.sessionId as SessionId,
        openedAt: new Date(),
        state: "working",
        ...from,
      });
      expect((await store().callingTurn(receiver))?.handed).toBe(true);
    }
    expect((await store().callingTurn(giver))?.handed).toBe(false);
  });
});
