import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  type TaskProposalId,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import {
  createWorkFinder,
  placeSource,
  readSources,
  SOURCE_SET_LIMIT,
  type StoredWork,
  sourceSetOf,
  type WorkPlace,
  type WorkQuery,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { encodeEventCursor } from "../cursors.ts";
import {
  createPostgresSessionReader,
  createPostgresWorkReadStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresBoundReplyStore } from "../surface/bound-replies.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { addTurnSources } from "./answer-posts.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { createPostgresWorkStore } from "./find-work.ts";

const TEAM = "T0WORK";
const PUBLIC = "C0WORK";
const PRIVATE = "C0WORKPRIVATE";

const QUERY: WorkQuery = {
  words: [],
  from: null,
  to: null,
  states: null,
  routine: null,
  after: null,
  limit: 20,
};

describe("an agent finds its own work", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  let agentId: string;
  let release: string;
  let asker: string;
  let installationId: string;
  const channels = new Map<string, string>();
  let clock = Date.parse("2026-01-01T00:00:00Z");

  type Work = {
    title?: string;
    request?: string;
    answer?: string | undefined;
    /** Said once what it left running in the background ended. */
    after?: string;
    /** The status of its last turn. */
    ended?: string;
    errorCode?: string;
    channelId?: string;
    session?: Partial<typeof schema.sessions.$inferInsert>;
    sources?: unknown;
  };

  async function work({
    title = `work ${randomUUID()}`,
    request = "do it",
    answer,
    after,
    ended = "completed",
    errorCode,
    channelId = PUBLIC,
    session,
    sources = null,
  }: Work = {}): Promise<string> {
    const id = randomUUID();
    clock += 60_000;
    const at = new Date(clock);
    await db.insert(schema.sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: release,
      parentConversationId: channels.get(channelId),
      createdByUserId: asker,
      title,
      titleSource: "user",
      status: "idle",
      createdAt: at,
      lastTurnAt: at,
      ...session,
    } as never);
    const attemptId = `att_${randomUUID()}`;
    const [turn] = await db
      .insert(schema.turns)
      .values({
        sessionId: id,
        sequence: 1,
        message: request,
        requesterKind: "user",
        requesterId: asker,
        status: ended,
        errorCode: errorCode ?? null,
        attemptId,
        // As the engine ends a turn: with no text of its own.
        resultJson: { result: { subtype: "success" } },
        sources,
        endedAt: at,
      } as never)
      .returning({ id: schema.turns.id });
    if (answer !== undefined) {
      const said = (text: string, over = {}) => ({
        sessionId: id,
        turnId: turn?.id,
        attemptId,
        type: "assistant",
        payload: { type: "assistant" },
        neutral: { text },
        ...over,
      });
      await db.insert(schema.events).values([
        said("first a look around"),
        said(answer),
        said("from a subagent", {
          payload: { type: "assistant", parent_tool_use_id: "t1" },
        }),
        ...(after === undefined
          ? []
          : [said(after, { neutral: { text: after, after_turn: 1 } })]),
      ] as never);
    }
    return id;
  }

  const deleted = (ts: string) =>
    db.insert(schema.deletedSources).values({
      workspaceId: ws,
      teamId: TEAM,
      channelId: PUBLIC,
      ts,
      deletedAt: new Date(),
    } as never);

  /** The answer of its first turn went up as the post `ts`. */
  const posted = (sessionId: string, ts: string) =>
    db.insert(schema.slackOutbox).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      slackAppId: randomUUID(),
      installationId,
      kind: "reply",
      channelId: PUBLIC,
      threadTs: ts,
      sessionId,
      sessionLinkId: randomUUID(),
      body: { text: "the answer" },
      dedupeKey: `reply:${sessionId}`,
      sourcesTurn: 1,
      status: "sent",
      slackTs: ts,
    } as never);

  const lastTurn = async (sessionId: string) =>
    (
      await client.query<{ id: number }>(
        "SELECT id FROM turns WHERE session_id = $1 ORDER BY sequence DESC LIMIT 1",
        [sessionId],
      )
    ).rows[0]?.id ?? null;

  /** Its last turn called these tools, each a name and how it ended. */
  async function used(
    id: string,
    calls: readonly (readonly [string, string])[],
  ) {
    for (const [name, outcome] of calls) {
      const [event] = await db
        .insert(schema.events)
        .values({
          sessionId: id,
          turnId: await lastTurn(id),
          type: "tool_use",
          payload: {},
        } as never)
        .returning({ id: schema.events.id });
      await db.insert(schema.toolCalls).values({
        useEventId: event?.id as number,
        ord: 1,
        sessionId: id,
        attemptKey: "",
        name,
        outcome,
        at: new Date(),
        createdAt: new Date(),
      });
    }
  }

  /** Its last turn was refused `host`, and someone asked to have it allowed. */
  async function refused(
    sessionId: string,
    host: string,
    {
      ofAgent = agentId,
      decidedAt = null as Date | null,
      turnKnown = true,
    } = {},
  ) {
    const requestId = randomUUID();
    await client.query(
      "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port) VALUES (gen_random_uuid(), $1, $2, $3, $4, 443)",
      [
        sessionId,
        randomUUID(),
        turnKnown ? await lastTurn(sessionId) : null,
        host,
      ],
    );
    await client.query(
      "INSERT INTO egress_allow_requests (id, workspace_id, host, port, state, decided_at) VALUES ($1, $2, $3, 443, $4, $5)",
      [
        requestId,
        ws,
        host,
        decidedAt === null ? "open" : "returned",
        decidedAt?.toISOString() ?? null,
      ],
    );
    await client.query(
      "INSERT INTO egress_allow_request_agents (request_id, workspace_id, agent_id, first_denied_at, last_denied_at, recorded_denied_turns) VALUES ($1, $2, $3, now(), now(), 1)",
      [requestId, ws, ofAgent],
    );
  }

  const finder = () =>
    createWorkFinder({
      store: createPostgresWorkStore(db),
      events: createPostgresSessionReader(db),
      consoleOrigin: "https://werft.example",
    });

  const inPublic = (): WorkPlace => ({
    workspaceId: ws,
    agentId,
    audiences: [{ kind: "workspace", slackTeamId: TEAM, channelId: PUBLIC }],
    viewers: [],
    except: null,
    handsOnFrom: null,
    addressReader: null,
  });
  const inDm = (): WorkPlace => ({
    ...inPublic(),
    audiences: [{ kind: "person", userId: asker, teamId: null }],
    viewers: [
      {
        userId: asker,
        apiKeyId: null,
        keyAgentId: null,
        agentIds: [agentId],
        privateChannels: [channels.get(PRIVATE) as string],
      },
    ],
    addressReader: { userId: asker, manages: false },
  });

  /** The same person's, in their conversation with the assistant. */
  const withAssistant = (): WorkPlace => ({
    ...inDm(),
    audiences: [{ kind: "assistant", userId: asker }],
  });

  const search = async (
    query: Partial<WorkQuery>,
    place: WorkPlace = inPublic(),
  ) => (await finder().search(place, { ...QUERY, ...query })).works;
  const titles = (works: StoredWork[]) => works.map(({ title }) => title);

  beforeAll(async () => {
    client = await migratedPGlite();
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    release = await makeFixtureRelease(db, { workspaceId: ws });
    ({ agentId } = await releaseAgent(db, release));
    installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: "A0WORK",
      teamId: TEAM,
      botUserId: "U0WORKBOT",
      status: "verified",
      verifiedAt: new Date(),
    });
    for (const [channelId, surfaceKind] of [
      [PUBLIC, "public_channel"],
      [PRIVATE, "private_channel"],
    ] as const) {
      const id = randomUUID();
      channels.set(channelId, id);
      await db.insert(schema.surfaceBindings).values({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind,
        mode: "on",
        listen: "free",
        status: "ready",
        ceilingActions: [],
        ceilingDisclosure: "summary",
        externalSharedAt: new Date(),
      });
      await db.insert(schema.conversations).values({
        id,
        workspaceId: ws,
        agentId,
        kind: "channel",
        teamId: TEAM,
        channelId,
      } as never);
    }
    asker = idOf(await person(db, ws, "member"));
  }, 60_000);

  afterAll(() => client.close());

  test("by any of the words, what holds more of them first, spaces aside", async () => {
    const mark = randomUUID().slice(0, 8);
    await work({ title: `자산 실사 ${mark}` });
    await work({ title: `자산실사표 정리`, answer: `표를 만들었다 ${mark}` });
    await work({ title: "다른 일", request: "장비를 세어 줘" });
    expect(titles(await search({ words: ["자산실사", "표를"] }))).toEqual([
      "자산실사표 정리",
      `자산 실사 ${mark}`,
    ]);
    expect(titles(await search({ words: ["자산 실사"] }))).toHaveLength(2);
    expect(titles(await search({ words: ["장비를"] }))).toEqual(["다른 일"]);
    // Its own last words, and not a subagent's.
    expect(await search({ words: ["표를"] })).toMatchObject([
      { answer: `표를 만들었다 ${mark}` },
    ]);
    expect(await search({ words: ["subagent"] })).toEqual([]);
    expect(await search({ words: ["없는말없는말"] })).toEqual([]);
  });

  test("how it stands, and why it did not finish", async () => {
    const paused = {
      admissionState: "paused",
      pauseReason: "emergency_stopped",
    } as const;
    const [failed, going, cut, held, done, pausedSince, lostSince] = [
      await work({ ended: "failed", errorCode: "BUDGET_EXCEEDED" }),
      await work({ session: { status: "running" }, ended: "running" }),
      await work({ session: paused, ended: "interrupted" }),
      await work({ session: { ...paused, status: "queued" }, ended: "queued" }),
      await work(),
      // Held only after it had answered.
      await work({ session: paused }),
      await work({ session: { admissionState: "recovery_required" } }),
    ];
    const found = new Map(
      (await search({})).map((one) => [one.id, [one.state, one.reason]]),
    );
    expect(found.get(failed)).toEqual(["failed", "budget_exceeded"]);
    expect(found.get(going)).toEqual(["in_progress", null]);
    for (const id of [cut, held]) {
      expect(found.get(id)).toEqual(["stopped", "emergency_stopped"]);
    }
    for (const id of [done, pausedSince, lostSince]) {
      expect(found.get(id)).toEqual(["finished", null]);
    }
    const states = await search({ states: ["failed"] });
    expect(states.map(({ id }) => id)).toContain(failed);
    expect(new Set(states.map(({ state }) => state))).toEqual(
      new Set(["failed"]),
    );
  });

  test("the latest twenty, then the rest from where that ended", async () => {
    const mark = `page${randomUUID().slice(0, 8)}`;
    const ids: string[] = [];
    for (let n = 0; n < 21; n++) ids.unshift(await work({ title: mark }));
    for (const words of [[], [mark]]) {
      const first = await finder().search(inPublic(), { ...QUERY, words });
      expect(first.works.map(({ id }) => id)).toEqual(ids.slice(0, 20));
      expect(first.more).toBe(true);
      const rest = await finder().search(inPublic(), {
        ...QUERY,
        words,
        after: first.works.at(-1)?.cursor ?? null,
      });
      expect(rest.works[0]?.id).toBe(ids[20] as string);
    }
  });

  test("within the days asked for", async () => {
    const mark = `days${randomUUID().slice(0, 8)}`;
    const at = new Date("2025-06-15T12:00:00Z");
    await work({ title: mark, session: { createdAt: at, lastTurnAt: at } });
    const within = (from: string, to: string) =>
      search({ words: [mark], from: new Date(from), to: new Date(to) });
    expect(await within("2025-06-15", "2025-06-16")).toHaveLength(1);
    expect(await within("2025-06-16", "2025-06-17")).toHaveLength(0);
    expect(await within("2025-06-14", "2025-06-15")).toHaveLength(0);
  });

  test("a work the place may not be told of reads as none, by any field of the answer", async () => {
    const mark = `hidden${randomUUID().slice(0, 8)}`;
    const id = await work({ title: mark, channelId: PRIVATE });
    const hidden = await finder().search(inPublic(), {
      ...QUERY,
      words: [mark],
    });
    const none = await finder().search(inPublic(), {
      ...QUERY,
      words: [randomUUID()],
    });
    expect(hidden).toEqual(none);
    expect(await finder().read(inPublic(), id)).toEqual(
      await finder().read(inPublic(), randomUUID()),
    );
    expect((await finder().read(inDm(), id))?.title).toBe(mark);
  });

  test("of a work told of other channels, its words to a person alone", async () => {
    const mark = `told${randomUUID().slice(0, 8)}`;
    const id = await work({
      title: mark,
      answer: mark,
      session: { closedToGuests: true, toldChannelIds: ["C0OTHER"] },
    });
    await refused(id, "told.example.com");
    // Nor does what it is not told of show in what a word finds.
    expect(await search({ words: [mark] })).toEqual([]);
    const listed = (await search({})).find((one) => one.id === id);
    expect(listed).toMatchObject({
      title: null,
      request: null,
      answer: null,
      addressRequests: [],
    });
    for (const alone of [inDm(), withAssistant()]) {
      expect(await search({ words: [mark] }, alone)).toMatchObject([
        {
          title: mark,
          addressRequests: [
            { address: "told.example.com:443", state: "waiting" },
          ],
        },
      ]);
    }
  });

  test("[보안] of the requests for its addresses, none of another agent and none decided before it was refused", async () => {
    const id = await work();
    await refused(id, "own.example.com");
    await refused(id, "others.example.com", { ofAgent: randomUUID() });
    await refused(id, "before.example.com", {
      decidedAt: new Date("2025-01-01T00:00:00Z"),
    });
    const listed = (await search({}, inDm())).find((one) => one.id === id);
    expect(listed?.addressRequests).toEqual([
      { address: "own.example.com:443", state: "waiting", decidedAt: null },
    ]);
  });

  test("[보안] an address is told to whoever asked for the turn it was refused in, to a manager, and to no one else, who is told how its request stands", async () => {
    const other = idOf(await person(db, ws, "member"));
    // Whoever asked and is no longer of the company.
    const gone = randomUUID();
    const id = await work();
    await refused(id, "first.example.com");
    for (const [n, requesterId] of [other, gone].entries()) {
      await db.insert(schema.turns).values({
        sessionId: id,
        sequence: n + 2,
        message: "and then?",
        status: "completed",
        attemptId: `att_${randomUUID()}`,
        requesterKind: "user",
        requesterId,
      } as never);
      await refused(id, `later-${n}.example.com`);
    }
    await refused(id, "unknown.example.com", { turnKnown: false });
    const [first, second, third] = [
      "first.example.com:443",
      "later-0.example.com:443",
      "later-1.example.com:443",
    ];
    for (const [addressReader, expected] of [
      [{ userId: asker, manages: false }, [first, null, null, null]],
      [{ userId: other, manages: false }, [null, second, null, null]],
      [{ userId: gone, manages: false }, [null, null, null, null]],
      [{ userId: other, manages: true }, [first, second, third, null]],
      [null, [null, null, null, null]],
    ] as const) {
      const place = { ...inDm(), addressReader };
      const listed = (await search({}, place)).find((one) => one.id === id);
      const read = await finder().read(place, id);
      for (const one of [listed, read]) {
        expect(one?.addressRequests).toEqual(
          expected.map((address) => ({
            address,
            state: "waiting",
            decidedAt: null,
          })),
        );
      }
    }
  });

  test("[보안] of the works in one list, each one's addresses to whoever asked for that work", async () => {
    const other = idOf(await person(db, ws, "member"));
    // Each refused in a turn of the same number.
    const theirs = await work();
    const mine = await work();
    await db
      .update(schema.turns)
      .set({ requesterId: other })
      .where(eq(schema.turns.sessionId, theirs));
    await refused(theirs, "theirs.example.com");
    await refused(mine, "mine.example.com");
    const told = async (userId: string) => {
      const works = await search(
        {},
        { ...inDm(), addressReader: { userId, manages: false } },
      );
      return [theirs, mine].map((id) =>
        works
          .find((one) => one.id === id)
          ?.addressRequests.map(({ address }) => address),
      );
    };
    expect(await told(asker)).toEqual([[null], ["mine.example.com:443"]]);
    expect(await told(other)).toEqual([["theirs.example.com:443"], [null]]);
  });

  test("[보안] a work whose title Werft wrote for a package update is told by how it stands alone, and by any other title in words", async () => {
    const mark = `held${randomUUID().slice(0, 8)}`;
    // Its words are withheld here, and its title is not.
    const statusOnlyOf = async (title: string, over: Work = {}) => {
      const id = await work({ title, request: "", ...over });
      await db
        .update(schema.turns)
        .set({ message: "", status: "running" })
        .where(eq(schema.turns.sessionId, id));
      const listed = (await search({})).find((one) => one.id === id);
      return [listed?.title, listed?.statusOnly ?? false];
    };
    for (const title of [
      `acme/${mark} 저장소의 취약한 패키지를 고친 버전으로 올려 주세요.`,
      `Update the vulnerable packages of acme/${mark} to their fixed versions.`,
      `acme/${mark} リポジトリの脆弱なパッケージを修正済みのバージョンに更新してください。`,
    ]) {
      expect(await statusOnlyOf(title)).toEqual([title, true]);
    }
    for (const title of [
      `Update ${mark}`,
      `Update the vulnerable packages of ${mark}, lib to their fixed versions.`,
    ]) {
      expect(await statusOnlyOf(title)).toEqual([title, false]);
    }
    const said =
      "Update the vulnerable packages of acme/app to their fixed versions.";
    const answered = await work({ title: said, answer: "lib is held" });
    await db
      .update(schema.turns)
      .set({ message: "" })
      .where(eq(schema.turns.sessionId, answered));
    const [one] = (await search({})).filter(({ id }) => id === answered);
    expect([one?.answer, one?.statusOnly]).toEqual(["lib is held", undefined]);
    // So is what it answered first, and an address it was refused.
    const twice = await answeredTwice({ title: said });
    await db
      .delete(schema.events)
      .where(eq(schema.events.turnId, (await lastTurn(twice)) ?? 0));
    const stopped = await work({ title: said, request: "" });
    await refused(stopped, `${mark}.example`);
    await db
      .update(schema.turns)
      .set({ message: "" })
      .where(inArray(schema.turns.sessionId, [twice, stopped]));
    const rest = new Map((await search({})).map((work) => [work.id, work]));
    const first = rest.get(twice);
    expect([first?.firstAnswer, first?.answer, first?.statusOnly]).toEqual([
      "It is 5 minutes.",
      null,
      undefined,
    ]);
    expect(rest.get(stopped)?.addressRequests).toHaveLength(1);
    expect(rest.get(stopped)?.statusOnly).toBeUndefined();
    // So is a tool that failed in it.
    const failing = await work({ title: said, request: "" });
    await db
      .update(schema.turns)
      .set({ message: "" })
      .where(eq(schema.turns.sessionId, failing));
    const failingNow = async () =>
      (await search({})).find((one) => one.id === failing);
    expect((await failingNow())?.statusOnly).toBe(true);
    await used(failing, [["Read", "failed"]]);
    expect((await failingNow())?.failedCalls).toHaveLength(1);
    expect((await failingNow())?.statusOnly).toBeUndefined();
    // Read in detail, its steps are words too.
    const working = { title: said, answer: "a look", ended: "running" };
    const id = await work({ ...working, request: "" });
    await db
      .update(schema.turns)
      .set({ message: "" })
      .where(eq(schema.turns.sessionId, id));
    const [listed] = (await search({})).filter((one) => one.id === id);
    expect(listed?.statusOnly).toBe(true);
    const read = await finder().read(inPublic(), id);
    expect(read?.steps).not.toEqual([]);
    expect(read?.statusOnly).toBeUndefined();
  });

  test("[보안] a routine's name is told, and found by, only where all who ask are inside its agent", async () => {
    const mark = `routine${randomUUID().slice(0, 8)}`;
    const id = await work({
      title: mark,
      session: { requesterKind: "routine", requesterId: randomUUID() },
    });
    const inside = idOf(await person(db, ws, "owner"));
    const askedBy = (...userIds: string[]): WorkPlace => ({
      ...inPublic(),
      viewers: userIds.map((userId) => ({
        userId,
        apiKeyId: null,
        agentIds: [agentId],
      })),
    });
    const told = async (place: WorkPlace) => [
      (await search({}, place)).find((one) => one.id === id)?.title,
      titles(await search({ words: [mark] }, place)),
    ];
    expect(await told(askedBy(inside))).toEqual([mark, [mark]]);
    for (const place of [
      askedBy(),
      askedBy(asker),
      askedBy(inside, asker),
      askedBy(asker, inside),
    ]) {
      expect(await told(place)).toEqual([null, []]);
    }
  });

  test("[보안] a work stays its person's as its session does, or where the memory a private one was handed is not known", async () => {
    const mark = `stays${randomUUID().slice(0, 8)}`;
    const one = async (
      scope: "private" | "workspace",
      {
        staysPrivate = false,
        started = true,
        folders = [] as string[] | null,
      } = {},
    ) => {
      const id = await work({ title: mark, session: { staysPrivate } });
      await db
        .insert(schema.sessionShares)
        .values({ sessionId: id, ownerId: ws, workspaceId: ws, scope });
      await db
        .update(schema.turns)
        .set({
          startedAt: started ? new Date() : null,
          memoryAccess: "read_write",
          memoryFolderIds: folders,
        })
        .where(eq(schema.turns.sessionId, id));
      return id;
    };
    const expected = new Map([
      [await one("private"), false],
      [await one("private", { staysPrivate: true }), true],
      [await one("private", { folders: null }), true],
      [await one("private", { folders: null, started: false }), false],
      // Others are shown it already.
      [await one("workspace", { folders: null }), false],
    ]);
    expect(
      new Map(
        (await search({ words: [mark] }, inDm())).map((found) => [
          found.id,
          found.staysPrivate,
        ]),
      ),
    ).toEqual(expected);
  });

  const keyOf = (ts: string) => ({ team_id: TEAM, channel_id: PUBLIC, ts });
  /** A source set as a turn stores it. */
  const sourcesOf = (
    direct: string[],
    inherited: string[] = [],
    over: { overflow?: true } = {},
  ) => ({
    direct: direct.map(keyOf),
    inherited: inherited.map(keyOf),
    ...over,
  });
  let posts = 0;
  const nextTs = () => `1700000001.${String(++posts).padStart(6, "0")}`;

  /** A work that answered its first request, and then another. */
  async function answeredTwice(over: Work = {}, sources: unknown = null) {
    const id = await work({ answer: "It is 5 minutes.", ...over });
    const attemptId = `att_${randomUUID()}`;
    const [turn] = await db
      .insert(schema.turns)
      .values({
        sessionId: id,
        sequence: 2,
        message: "and the other?",
        status: "completed",
        attemptId,
        sources,
      } as never)
      .returning({ id: schema.turns.id });
    await db.insert(schema.events).values({
      sessionId: id,
      turnId: turn?.id,
      attemptId,
      type: "assistant",
      payload: { type: "assistant" },
      neutral: { text: "I could not look that up." },
    } as never);
    return id;
  }

  /** The posts listed as the sources of what is told of a work. */
  const listed = (sources: readonly unknown[] = []) =>
    [
      ...new Set(
        sources.flatMap((stored) => {
          const { direct, inherited } = sourceSetOf(stored);
          return [...direct, ...inherited].map(({ place }) => place?.ts);
        }),
      ),
    ].sort();

  test("not by a message that was deleted since", async () => {
    const mark = `gone${randomUUID().slice(0, 8)}`;
    const ts = "1700000000.000100";
    const id = await work({
      request: mark,
      answer: mark,
      sources: sourcesOf([ts]),
    });
    expect(await search({ words: [mark] })).toHaveLength(1);
    await deleted(ts);
    expect(await search({ words: [mark] })).toEqual([]);
    expect((await search({})).find((one) => one.id === id)).toMatchObject({
      request: null,
      answer: null,
    });
  });

  test("[보안] each text while every post it rests on stands, those before its turn too, and with all of them as its sources", async () => {
    const made = { titleSource: "derived" } as const;
    /** What is told of a work whose turns rest on `asked`, `before`, `after`. */
    const told = async (
      gone: "asked" | "before" | "after" | null,
      { title = made as object, overflow = {} } = {},
    ) => {
      const ts = { asked: nextTs(), before: nextTs(), after: nextTs() };
      const id = await answeredTwice(
        { sources: sourcesOf([ts.asked], [ts.before]), session: title },
        sourcesOf([ts.after], [ts.before, ts.asked], overflow),
      );
      const other = await work();
      if (gone !== null) await deleted(ts[gone]);
      const works = await search({});
      expect(works.map((one) => one.id)).toContain(other);
      const one = works.find((each) => each.id === id);
      const read = await finder().read(inPublic(), id);
      const names = Object.entries(ts);
      const namesOf = (sources: readonly unknown[] | undefined) =>
        listed(sources).map(
          (post) => names.find(([, each]) => each === post)?.[0],
        );
      // Read whole, it is told with its steps and theirs.
      expect(namesOf(read?.sources)).toEqual(namesOf(one?.sources));
      return {
        shown: [
          ...(one?.title == null ? [] : ["title"]),
          ...(one?.request == null ? [] : ["request"]),
          ...(one?.firstAnswer == null ? [] : ["first answer"]),
          ...(one?.answer == null ? [] : ["answer"]),
        ],
        steps: read?.steps.map((step) => step.text ?? null),
        sources: namesOf(one?.sources),
      };
    };
    const FIRST = ["title", "request", "first answer"];
    const stepsOf = (first: boolean, last: boolean) => [
      ...["first a look around", "It is 5 minutes.", "from a subagent"].map(
        (text) => (first ? text : null),
      ),
      last ? "I could not look that up." : null,
    ];
    expect(await told(null)).toEqual({
      shown: [...FIRST, "answer"],
      steps: stepsOf(true, true),
      sources: ["asked", "before", "after"],
    });
    const onlyFirst = {
      shown: FIRST,
      steps: stepsOf(true, false),
      sources: ["asked", "before"],
    };
    expect(await told("after")).toEqual(onlyFirst);
    // Past its list, a deleted post would not be seen.
    expect(await told(null, { overflow: { overflow: true } })).toEqual(
      onlyFirst,
    );
    for (const gone of ["asked", "before"] as const) {
      const none = { steps: stepsOf(false, false), sources: [] };
      expect(await told(gone)).toEqual({ shown: [], ...none });
      // A title a person gave rests on no post.
      expect(await told(gone, { title: {} })).toEqual({
        shown: ["title"],
        ...none,
      });
    }
  });

  test("what it said once its background work ended is its last answer", async () => {
    const mark = `later${randomUUID().slice(0, 8)}`;
    const id = await work({
      answer: "I started the count.",
      after: `The count came to 11. ${mark}`,
    });
    expect(await search({ words: [mark] })).toMatchObject([
      { id, answer: `The count came to 11. ${mark}` },
    ]);
  });

  test("[보안] work that read more posts than one set lists is told while none was deleted, and says why it is not once one was or they are not known", async () => {
    // Those of other tests.
    await client.query("DELETE FROM deleted_sources");
    const LONG = Array.from({ length: SOURCE_SET_LIMIT }, nextTs);
    const asked = nextTs();
    const cut = { overflow: true } as const;
    /** The second turn's set was cut: of what it inherits, `asked` is left out. */
    const inheriting = await answeredTwice(
      { sources: sourcesOf([asked]) },
      sourcesOf(LONG.slice(0, 2), LONG.slice(2), cut),
    );
    /** One turn alone read more than a set lists. */
    const reading = await work({
      answer: "It is 5 minutes.",
      sources: sourcesOf(LONG, [], cut),
      session: { createdAt: new Date() },
    });
    const unknown = await work({
      answer: "It is 5 minutes.",
      sources: sourcesOf([nextTs()], [], cut),
    });
    // Told elsewhere, nothing of it is said here, that included.
    const elsewhere = await work({
      answer: "It is 5 minutes.",
      sources: sourcesOf([nextTs()], [], cut),
      session: { closedToGuests: true, toldChannelIds: ["C0OTHER"] },
    });
    expect(
      (await search({})).find((one) => one.id === elsewhere),
    ).toMatchObject({ request: null, answer: null, unverified: false });
    const told = async () => {
      const works = await search({});
      return [inheriting, reading, unknown].map((id) => {
        const one = works.find((each) => each.id === id);
        return [one?.request != null, one?.answer != null, one?.unverified];
      });
    };
    const [whole, none] = [
      [true, true, false],
      [false, false, true],
    ];
    expect(await told()).toEqual([whole, whole, none]);
    // One the turn before it lists: of the other, it may be one past its list.
    await deleted(asked);
    expect(await told()).toEqual([none, none, none]);
  });

  describe("work that read more posts than one list holds", () => {
    const CUT = { overflow: true } as const;
    const ANSWER = "It is 5 minutes.";
    const many = (length = SOURCE_SET_LIMIT) => Array.from({ length }, nextTs);
    const cutWork = (over: Work = {}) =>
      work({
        answer: ANSWER,
        sources: sourcesOf(many(), [], CUT),
        session: { createdAt: new Date() },
        ...over,
      });
    /** A post no list names, gone from a channel nothing else speaks of. */
    const goneUnlisted = (hoursAgo = 0, ts = nextTs(), channel = "D0FAR") =>
      client.query(
        "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at, marked_at) VALUES ($1, $2, $3, $4, now(), now() - $5 * interval '1 hour')",
        [ws, TEAM, channel, ts, hoursAgo],
      );
    const answerOf = async (id: string, place = inPublic()) =>
      (await search({}, place)).find((one) => one.id === id)?.answer ?? null;
    const turnOf = async (sessionId: string) => {
      const [turn] = await db
        .select()
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, sessionId));
      if (turn === undefined) throw new Error("no turn");
      return turn;
    };
    const carried = (sessionId: string, from: string, hoursAgo: number) =>
      db.insert(schema.sessionCarriedTurns).values({
        sessionId,
        position: 0,
        fromSessionId: from,
        asked: "q",
        answered: "a",
        saidAt: new Date(Date.now() - hoursAgo * 3_600_000),
      } as never);

    beforeEach(() => client.query("DELETE FROM deleted_sources"));

    test("[보안] is told no more once any post of the workspace was deleted since it began, in a channel known or not", async () => {
      for (const channel of [PUBLIC, "D0FAR", "C0NOTKNOWN"]) {
        const id = await cutWork();
        expect(await answerOf(id)).toBe(ANSWER);
        await goneUnlisted(0, nextTs(), channel);
        expect(await answerOf(id)).toBeNull();
        await client.query("DELETE FROM deleted_sources");
      }
    });

    test("[보안] counts as such from the one post past what a list holds, as a turn's reads fill it", async () => {
      const reads = async (count: number) => {
        const id = await cutWork({
          sources: sourcesOf([nextTs()], [nextTs()]),
        });
        await addTurnSources(
          db,
          { sessionId: id, turnRowId: (await turnOf(id)).id },
          readSources(
            many(count).map((ts) =>
              placeSource({ teamId: TEAM, channelId: PUBLIC, ts }),
            ),
          ),
        );
        return id;
      };
      const full = await reads(SOURCE_SET_LIMIT - 2);
      const past = await reads(SOURCE_SET_LIMIT - 1);
      const told = () => Promise.all([full, past].map((id) => answerOf(id)));
      expect(await told()).toEqual([ANSWER, ANSWER]);
      await goneUnlisted();
      expect(await told()).toEqual([ANSWER, null]);
    });

    test("is told whatever was deleted before it began, or posted after it ended", async () => {
      const id = await cutWork();
      await goneUnlisted(1);
      await goneUnlisted(0, `${Math.floor(Date.now() / 1000)}.000100`);
      expect(await answerOf(id)).toBe(ANSWER);
    });

    test("[보안] is held to what was deleted since the oldest of the talk it carries on", async () => {
      const [from, first, second] = [
        await cutWork(),
        await cutWork(),
        await cutWork(),
      ];
      await carried(first, from, 3);
      await carried(second, first, 0);
      await goneUnlisted(4);
      expect(await answerOf(second)).toBe(ANSWER);
      await goneUnlisted(2);
      expect(await answerOf(from)).toBe(ANSWER);
      expect(await answerOf(first)).toBeNull();
      expect(await answerOf(second)).toBeNull();
    });

    test("[보안] is held to what was deleted since the session it carries on began", async () => {
      const from = await cutWork({
        session: { createdAt: new Date(Date.now() - 3 * 3_600_000) },
      });
      const id = await cutWork();
      await carried(id, from, 0);
      await goneUnlisted(2);
      expect(await answerOf(id)).toBeNull();
    });

    test("[보안] is told nowhere once an agent handed something on in it or in what it carries on, for when that was read is not known", async () => {
      for (const receives of [true, false]) {
        const [from, id] = [await cutWork(), await cutWork()];
        await carried(id, from, 0);
        expect(await answerOf(id)).toBe(ANSWER);
        const other = randomUUID();
        await client.query(
          `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id, receiver_agent_id, giver_turn_sequence, send_key, asked_by_user_id, person_wrote_at, opened_at, state, giver_session_id, receiver_session_id)
           VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 1, 'send', $3, now(), now(), 'working', $4, $5)`,
          [ws, agentId, asker, ...(receives ? [other, from] : [from, other])],
        );
        expect(await answerOf(from)).toBeNull();
        expect(await answerOf(id)).toBeNull();
      }
    });

    /** A session's running turn that is told of the works, then answers. */
    async function toldOf(works: string[], sources: unknown = null) {
      const id = await cutWork({
        answer: "As that work said.",
        ended: "running",
        sources,
        session: { createdAt: new Date(), status: "running" },
      });
      const found = (await search({})).filter((one) => works.includes(one.id));
      expect(found).toHaveLength(works.length);
      const { attemptId } = await turnOf(id);
      expect(
        await createPostgresWorkReadStore(db).keepForSession(
          { sessionId: id, attemptId: attemptId as string },
          found,
        ),
      ).toBe(true);
      await client.query(
        "UPDATE turns SET status = 'completed' WHERE session_id = $1",
        [id],
      );
      return id;
    }
    /** As the outbox judges an answer right before it is sent. */
    const stopped = async (id: string) => {
      const { sources } = await turnOf(id);
      return (
        (await db.transaction((tx) =>
          lockedDeletedSource(tx, {
            workspaceId: ws,
            sessionId: id,
            sources,
            throughTurn: 1,
          }),
        )) !== null
      );
    };

    test("[보안] an answer told of such work is neither sent nor told on once a post of it may be gone", async () => {
      const cut = await cutWork();
      const known = await work({
        answer: ANSWER,
        sources: sourcesOf([nextTs()]),
      });
      // One with sources of its own, and one with none.
      const of = [
        await toldOf([cut], sourcesOf([nextTs()])),
        await toldOf([cut]),
      ];
      const other = await toldOf([known], sourcesOf([nextTs()]));
      // Its own list was cut, and that of the work it was told of was not.
      const long = await toldOf([known], sourcesOf(many(), [], CUT));
      // What it is told on with goes on from it.
      const after = await cutWork();
      await carried(after, of[0] as string, 0);
      const all = [...of, after, other, long];
      const stops = () => Promise.all(all.map(stopped));
      const none = all.map(() => false);
      expect(await stops()).toEqual(none);
      await goneUnlisted(1);
      // Posted once that work had ended.
      await goneUnlisted(0, `${Math.floor(Date.now() / 1000)}.000100`);
      expect(await stops()).toEqual(none);
      await goneUnlisted();
      expect(await stops()).toEqual([true, true, true, false, false]);
      // One whose list names no post, of web inputs alone, is stopped too.
      await db
        .update(schema.turns)
        .set({ sources: sourcesOf([], [], CUT) } as never)
        .where(eq(schema.turns.sessionId, of[1] as string));
      expect(await stopped(of[1] as string)).toBe(true);
      expect(await answerOf(of[0] as string)).toBeNull();
      expect(await answerOf(of[1] as string)).toBeNull();
      expect(await answerOf(other)).toBe("As that work said.");
    });

    const secondsAgo = (seconds: number) =>
      `${Math.floor(Date.now() / 1000) - seconds}.000100`;

    test("[보안] is told no more, nor an answer told of it sent, once words typed on the web are deleted in Slack, whenever they were posted there", async () => {
      const cut = await cutWork();
      const answer = await toldOf([cut]);
      const tells = async () => [await answerOf(cut), await stopped(answer)];
      const inputOf = async (ts: string, web: boolean) => {
        await client.query(
          `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, requester_kind, requester_id, seq, slack_team_id, slack_channel_id, slack_ts, client_message_id, slack_mirror, conversation_turn_id, body_sha256, turn_id)
           VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 'user', $3, 1, $4, 'D0FAR', $5, $6, $7,
             CASE WHEN $8 THEN gen_random_uuid() END, CASE WHEN $8 THEN decode(repeat('00', 32), 'hex') END, CASE WHEN $8 THEN NULL ELSE 1 END)`,
          [
            ws,
            agentId,
            asker,
            TEAM,
            ts,
            ...(web ? [`typed-${randomUUID()}`, "pending"] : [null, null]),
            web,
          ],
        );
        await goneUnlisted(0, ts);
      };
      // Said in Slack once the work had ended.
      await inputOf(secondsAgo(30), false);
      expect(await tells()).toEqual([ANSWER, false]);
      await inputOf(secondsAgo(20), true);
      expect(await tells()).toEqual([null, true]);
    });

    test("[보안] is told no more once a conversation was deleted whole, for which of its posts were typed on the web is no longer known", async () => {
      const cut = await cutWork();
      await goneUnlisted(0, secondsAgo(30));
      expect(await answerOf(cut)).toBe(ANSWER);
      await client.query("UPDATE deleted_sources SET reason = 'admin_deleted'");
      expect(await answerOf(cut)).toBeNull();
    });

    test("[보안] an answer told of work still going is held to what was posted since its last ended turn", async () => {
      const going = await cutWork();
      await db.insert(schema.turns).values({
        sessionId: going,
        sequence: 2,
        message: "and then",
        status: "running",
        attemptId: `att_${randomUUID()}`,
        sources: sourcesOf(many(), [], CUT),
      } as never);
      const answer = await toldOf([going]);
      expect(await stopped(answer)).toBe(false);
      await goneUnlisted(0, secondsAgo(60));
      expect(await stopped(answer)).toBe(true);
    });
  });

  test("[보안] work that waits for a person says so wherever it is told of, and what it asks only where its words are told", async () => {
    // What it asks is all it says: its title is Werft's own.
    const id = await work({
      session: { status: "running" },
      ended: "running",
      title:
        "Update the vulnerable packages of acme/app to their fixed versions.",
      request: "",
    });
    await db
      .update(schema.turns)
      .set({ message: "" })
      .where(eq(schema.turns.sessionId, id));
    const asksFor = (kind: string, payload: object, minutesAgo: number) =>
      client.query(
        `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, payload, input_hash, expires_at, parked_at, created_at)
         SELECT $1, session_id, id, 'att', $3, $4::jsonb, 'h', now() + interval '1 hour', now(), now() - $5 * interval '1 minute'
         FROM turns WHERE session_id = $2`,
        [
          randomUUID(),
          id,
          kind,
          JSON.stringify({ kind, ...payload }),
          minutesAgo,
        ],
      );
    await client.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ('att', $1, 'exe', 1, 1, 0, 'lost', now())",
      [id],
    );
    await db
      .update(schema.sessions)
      .set({ admissionState: "paused", pauseReason: "awaiting_input" })
      .where(eq(schema.sessions.id, id));
    // What its thread is told of a message that comes meanwhile.
    const waits = () => createPostgresBoundReplyStore(db).waitsForPerson(id);
    expect(await waits()).toBe(false);
    await asksFor("permission", { tool: "Bash", input: { command: "ls" } }, 2);
    expect(await waits()).toBe(true);
    const question = { questions: [{ question: "Which of the two?" }] };
    await asksFor("question", question, 1);
    const told = async (place: WorkPlace): Promise<unknown[]> => {
      const one = (await search({}, place)).find((each) => each.id === id);
      return [
        one?.state,
        one?.waitsFor.map(({ what }) => what),
        one?.statusOnly ?? false,
      ];
    };
    const whole = ["waits_for_a_person", ["Bash", "Which of the two?"], false];
    expect(await told(inPublic())).toEqual(whole);
    expect(await told(inDm())).toEqual(whole);
    // Told of, it rests on what that turn read.
    const read = nextTs();
    const of = eq(schema.turns.sessionId, id);
    await db
      .update(schema.turns)
      .set({ sequence: 2, sources: sourcesOf([read]) } as never)
      .where(of);
    expect(
      listed((await search({})).find((each) => each.id === id)?.sources),
    ).toEqual([read]);
    await db
      .update(schema.turns)
      .set({ sequence: 1 } as never)
      .where(of);
    // A question is of what its turn read; that turn's posts are known no more.
    await db
      .update(schema.turns)
      .set({ sources: sourcesOf([nextTs()], [], { overflow: true }) } as never)
      .where(eq(schema.turns.sessionId, id));
    expect(await told(inPublic())).toEqual([
      "waits_for_a_person",
      ["Bash", null],
      true,
    ]);
    await db
      .update(schema.sessions)
      .set({ closedToGuests: true, toldChannelIds: ["C0OTHER"] })
      .where(eq(schema.sessions.id, id));
    expect(await told(inPublic())).toEqual(["waits_for_a_person", [], true]);
  });

  test("the answer to its first request too, when it answered another after it", async () => {
    const ts = "1700000000.000300";
    const sources = sourcesOf([ts]);
    const once = await work({ answer: "It is 5 minutes." });
    const twice = await answeredTwice();
    const toldElsewhere = await answeredTwice({
      session: { closedToGuests: true, toldChannelIds: ["C0OTHER"] },
    });
    const gone = await answeredTwice({ sources });
    const answers = async () =>
      new Map(
        (await search({})).map((one) => [
          one.id,
          [one.firstAnswer, one.answer],
        ]),
      );
    const both = ["It is 5 minutes.", "I could not look that up."];
    const before = await answers();
    expect(before.get(once)).toEqual([null, "It is 5 minutes."]);
    expect(before.get(twice)).toEqual(both);
    expect(before.get(gone)).toEqual(both);
    expect(before.get(toldElsewhere)).toEqual([null, null]);
    await deleted(ts);
    expect((await answers()).get(gone)).toEqual([null, both[1] as string]);
  });

  test("[보안] an address with the posts the turn it was refused in rests on as its sources, and none once one was deleted or they are not all known", async () => {
    const place = {
      ...inDm(),
      addressReader: { userId: asker, manages: true },
    };
    const told = async (gone: "after" | "before" | null, overflow = {}) => {
      const ts = { before: nextTs(), after: nextTs() };
      const id = await work();
      // It ended with no answer, and another was asked for after it.
      await db.insert(schema.turns).values(
        [2, 3].map((sequence) => ({
          sessionId: id,
          sequence,
          message: "read it",
          status: sequence === 2 ? "failed" : "completed",
          attemptId: `att_${randomUUID()}`,
          sources:
            sequence === 2
              ? sourcesOf([ts.after], [ts.before], overflow)
              : null,
        })) as never,
      );
      await client.query(
        "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port) SELECT gen_random_uuid(), session_id, attempt_id, id, 'rests.example.com', 443 FROM turns WHERE session_id = $1 AND sequence = 2",
        [id],
      );
      if (gone !== null) await deleted(ts[gone]);
      const one = await finder().read(place, id);
      return [
        one?.addressRequests.map(({ address, state }) => [address, state]),
        listed(one?.sources).length,
      ];
    };
    // One request for it stands, whichever work was refused it.
    await refused(await work(), "rests.example.com");
    expect(await told(null)).toEqual([
      [["rests.example.com:443", "waiting"]],
      2,
    ]);
    const withheld = [[[null, "waiting"]], 0];
    expect(await told("after")).toEqual(withheld);
    expect(await told("before")).toEqual(withheld);
    expect(await told(null, { overflow: true })).toEqual(withheld);
  });

  test("[보안] the first request's answer is that of the last turn at work on it, with that turn's sources", async () => {
    const ts = nextTs();
    const id = await work({ ended: "interrupted" });
    const says = async (sequence: number, text: string, over = {}) => {
      const attemptId = `att_${randomUUID()}`;
      const [turn] = await db
        .insert(schema.turns)
        .values({
          sessionId: id,
          sequence,
          message: "go on",
          status: "completed",
          attemptId,
          ...over,
        } as never)
        .returning({ id: schema.turns.id });
      await db.insert(schema.events).values({
        sessionId: id,
        turnId: turn?.id,
        attemptId,
        type: "assistant",
        payload: { type: "assistant" },
        neutral: { text },
      } as never);
    };
    const answers = async () => {
      // As listed: read whole, it is told with its steps and theirs.
      const one = (await search({})).find((each) => each.id === id);
      return [one?.firstAnswer, one?.answer, listed(one?.sources)];
    };
    await says(2, "It is 5 minutes.", {
      askedSequence: 1,
      sources: sourcesOf([ts]),
    });
    expect(await answers()).toEqual([null, "It is 5 minutes.", [ts]]);
    await says(3, "I could not look that up.");
    const both = ["It is 5 minutes.", "I could not look that up.", [ts]];
    expect(await answers()).toEqual(both);
    // Neither one that asked more, nor one at work on what came after it.
    await says(4, "The other is 9.", { askedSequence: 3 });
    expect(await answers()).toEqual([both[0], "The other is 9.", [ts]]);
    await deleted(ts);
    expect(await answers()).toEqual([null, "The other is 9.", []]);
  });

  test("[보안] an answer that was not posted, the first or the last, while every post it rests on stands", async () => {
    const [stands, goes] = [nextTs(), nextTs()];
    const kept = async (ts: string, asksAgain: boolean) => {
      const over = { ended: "interrupted", sources: sourcesOf([ts]) };
      const id = asksAgain
        ? await answeredTwice({ ...over, answer: undefined })
        : await work(over);
      await db.insert(schema.sessionShares).values({
        sessionId: id,
        ownerId: ws,
        workspaceId: ws,
        scope: "private",
      });
      await client.query(
        `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, payload, input_hash, expires_at, settled_reason)
         SELECT $1, session_id, id, 'att', 'permission', $3::jsonb, 'h', now(), 'request_denied'
         FROM turns WHERE session_id = $2 AND sequence = 1`,
        [
          randomUUID(),
          id,
          JSON.stringify({
            kind: "permission",
            tool: THREAD_POST_REQUEST_TOOL,
            input: { text: `kept ${ts}` },
          }),
        ],
      );
      return id;
    };
    const ids = [
      await kept(stands, true),
      await kept(goes, true),
      await kept(stands, false),
      await kept(goes, false),
    ];
    const told = async () => {
      const answers = [];
      for (const id of ids) {
        const one = await finder().read(inDm(), id);
        answers.push([one?.firstAnswer, one?.answer]);
      }
      return answers;
    };
    const second = "I could not look that up.";
    expect(await told()).toEqual([
      [`kept ${stands}`, second],
      [`kept ${goes}`, second],
      [null, `kept ${stands}`],
      [null, `kept ${goes}`],
    ]);
    await deleted(goes);
    expect(await told()).toEqual([
      [`kept ${stands}`, second],
      [null, second],
      [null, `kept ${stands}`],
      [null, null],
    ]);
  });

  test("a long answer kept in parts is found and told whole", async () => {
    const mark = `parts${randomUUID().slice(0, 8)}`;
    const id = await work({ answer: "It starts here, " });
    const [turn] = await db
      .select()
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, id));
    await db.insert(schema.events).values(
      ["goes on, ", `and ends: ${mark}`].map((text) => ({
        sessionId: id,
        turnId: turn?.id,
        attemptId: turn?.attemptId,
        type: "assistant",
        payload: { continues: true },
        neutral: { text },
      })) as never,
    );
    expect(await search({ words: [mark] })).toMatchObject([
      { id, answer: `It starts here, goes on, and ends: ${mark}` },
    ]);
  });

  test("nor by an answer whose post was deleted", async () => {
    const mark = `unsaid${randomUUID().slice(0, 8)}`;
    const id = await work({ answer: mark });
    const ts = "1700000000.000700";
    await posted(id, ts);
    expect(await search({ words: [mark] })).toHaveLength(1);
    await deleted(ts);
    expect(await search({ words: [mark] })).toEqual([]);
    expect(await finder().read(inPublic(), id)).toMatchObject({ answer: null });
    // Nor is it told as the first one, with another after it.
    await db.insert(schema.turns).values({
      sessionId: id,
      sequence: 2,
      message: "and the other?",
      status: "completed",
      attemptId: `att_${randomUUID()}`,
    } as never);
    expect(await finder().read(inPublic(), id)).toMatchObject({
      firstAnswer: null,
    });
  });

  test("[보안] none an owner hid, by its words or its id", async () => {
    const mark = `shut${randomUUID().slice(0, 8)}`;
    const id = await work({ title: mark });
    expect(await search({ words: [mark] })).toHaveLength(1);
    await client.query(
      "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, gen_random_uuid(), 'own')",
      [id],
    );
    for (const place of [inPublic(), inDm()]) {
      expect(await search({ words: [mark] }, place)).toEqual([]);
      expect(await finder().read(place, id)).toBeNull();
    }
  });

  test("never another agent's, nor the session that asks", async () => {
    const mark = `own${randomUUID().slice(0, 8)}`;
    const id = await work({ title: mark });
    const other = await makeFixtureRelease(db, { workspaceId: ws });
    const place = {
      ...inDm(),
      agentId: (await releaseAgent(db, other)).agentId,
    };
    expect(await search({ words: [mark] }, place)).toEqual([]);
    expect(await finder().read(place, id)).toBeNull();
    expect(
      await search({ words: [mark] }, { ...inPublic(), except: id }),
    ).toEqual([]);
  });

  test("its pull requests, who asked, and a page to open", async () => {
    const id = await work();
    const url = "https://github.com/acme/web/pull/7";
    await db.insert(schema.sessionOutcomes).values({
      id: randomUUID(),
      ownerId: ws,
      sessionId: id,
      type: "github_pull_request",
      url,
      state: "open",
      stateChangedAt: new Date(),
    });
    expect(await finder().read(inPublic(), id)).toMatchObject({
      pullRequests: [{ url, state: "open" }],
      askedBy: "member",
      link: `https://werft.example/sessions/${id}`,
    });
  });

  test("its steps, with no tool's input or output", async () => {
    const id = await work();
    await db.insert(schema.events).values([
      {
        sessionId: id,
        type: "assistant",
        payload: { type: "assistant", text: "I looked at the ledger." },
      },
    ]);
    const read = await finder().read(inPublic(), id);
    expect(read?.steps).toEqual([
      expect.objectContaining({
        kind: "said",
        text: "I looked at the ledger.",
      }),
    ]);
  });

  test("[보안] the tools that failed in it, listed and read alike, and none of a turn whose words or answer are gone or of a work told without words", async () => {
    const failedIn = async (id: string, place = inPublic()) => {
      const listed = (await search({}, place)).find((one) => one.id === id);
      const read = await finder().read(place, id);
      expect(read?.failedCalls).toEqual(listed?.failedCalls as never);
      return listed?.failedCalls;
    };

    const id = await work();
    expect(await failedIn(id)).toEqual([]);
    await used(id, [
      ["Read", "failed"],
      ["Bash", "failed"],
      ["Read", "failed"],
      ["Grep", "ok"],
      ["Glob", "unknown"],
    ]);
    expect(await failedIn(id)).toEqual([
      { tool: "Read", times: 2 },
      { tool: "Bash", times: 1 },
    ]);
    // Archived, a call says no more of which turn it was made in.
    await client.query("DELETE FROM events WHERE session_id = $1", [id]);
    expect(await failedIn(id)).toEqual([{ tool: null, times: 3 }]);

    const ts = "1700000900.000100";
    const direct = [{ team_id: TEAM, channel_id: PUBLIC, ts }];
    const gone = await work({ sources: { direct, inherited: [] } });
    await used(gone, [["Read", "failed"]]);
    expect(await failedIn(gone)).toHaveLength(1);
    await deleted(ts);
    expect(await failedIn(gone)).toEqual([]);

    const taken = await work();
    await used(taken, [
      ["Bash", "failed"],
      ["Read", "failed"],
    ]);
    const post = "1700000900.000200";
    await posted(taken, post);
    await db.insert(schema.turns).values({
      sessionId: taken,
      sequence: 2,
      message: "and the other?",
      status: "completed",
      attemptId: `att_${randomUUID()}`,
    } as never);
    await used(taken, [["Read", "failed"]]);
    expect(await failedIn(taken)).toEqual([
      { tool: "Read", times: 2 },
      { tool: "Bash", times: 1 },
    ]);
    await deleted(post);
    expect(await failedIn(taken)).toEqual([{ tool: "Read", times: 1 }]);

    const wordless = await work({
      session: { closedToGuests: true, toldChannelIds: ["C0OTHER"] },
    });
    await used(wordless, [["Read", "failed"]]);
    expect(await failedIn(wordless)).toEqual([]);
    expect(await failedIn(wordless, inDm())).toHaveLength(1);
  });

  test("its newest thirty steps, read from just before them, or past those archived", async () => {
    const id = await work();
    const ids: number[] = [];
    for (let n = 0; n < 35; n++) {
      const [row] = await db
        .insert(schema.events)
        .values({
          sessionId: id,
          type: "assistant",
          payload: { type: "assistant", text: `step ${n}` },
        })
        .returning({ id: schema.events.id });
      ids.push(row?.id as number);
    }
    const stored = (of: string) =>
      createPostgresWorkStore(db).read(inPublic(), of, 30);
    expect((await stored(id))?.events).toEqual({
      ownerId: ws,
      after: encodeEventCursor(ids[4] as number),
    });
    const steps = (await finder().read(inPublic(), id))?.steps;
    expect(steps?.map((step) => step.text)).toEqual(
      Array.from({ length: 30 }, (_, n) => `step ${n + 5}`),
    );

    const archived = await work();
    await db.insert(schema.sessionEventArchives).values({
      sessionId: archived,
      fromId: 1,
      throughId: 7,
      objectKey: `archives/${archived}/1`,
      versionId: "v1",
      sha256: createHash("sha256").update(archived).digest("hex"),
      eventCount: 7,
      bytes: 700,
      lastCreatedAt: new Date(),
      lastOccurredAt: new Date(),
    });
    expect((await stored(archived))?.events?.after).toBe(encodeEventCursor(7));
  });

  test("the channels it was said in, none known once one it was told of is not", async () => {
    const id = await work();
    const channelsOf = async () => {
      const read = (await finder().read(inDm(), id))?.channels;
      return read == null ? null : [...read].sort();
    };
    expect(await channelsOf()).toEqual([PUBLIC]);
    for (const [told, expected] of [
      [["C0OTHER"], ["C0OTHER", PUBLIC]],
      [null, null],
    ] as const) {
      await db
        .update(schema.sessions)
        .set({ closedToGuests: true, toldChannelIds: told?.slice() ?? null })
        .where(eq(schema.sessions.id, id));
      expect(await channelsOf()).toEqual(expected && [...expected]);
    }
  });

  test("takes messages handed on from its own conversation alone, while it is open", async () => {
    const id = await work();
    const open = async (channelId: string | null) =>
      (
        await finder().read(
          {
            ...inPublic(),
            handsOnFrom:
              channelId === null
                ? null
                : {
                    conversationId: channels.get(channelId) as string,
                    personUserId: null,
                  },
          },
          id,
        )
      )?.open;
    expect(await open(PUBLIC)).toBe(true);
    expect(await open(PRIVATE)).toBe(false);
    expect(await open(null)).toBe(false);
    await db
      .update(schema.sessions)
      .set({ admissionState: "closed" })
      .where(eq(schema.sessions.id, id));
    expect(await open(PUBLIC)).toBe(false);
  });

  describe("a proposal of its own", () => {
    async function proposal(
      goal: string,
      channelId: string,
      row: Partial<typeof schema.taskProposals.$inferInsert> = {},
    ) {
      const [topicId, turnId, id] = [randomUUID(), randomUUID(), randomUUID()];
      await db.insert(schema.taskProposals).values({
        id,
        workspaceId: ws,
        agentId,
        conversationId: channels.get(channelId),
        topicId,
        turnId,
        sourceTs: "1700000000.000200",
        draft: { goal, doneWhen: "done", repository: null },
        state: "open",
        openedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
        ...row,
      } as never);
      return id;
    }

    test("is found open, and as not taken up once it lapsed", async () => {
      const mark = `idea${randomUUID().slice(0, 8)}`;
      const id = await proposal(mark, PUBLIC);
      const state = async () =>
        (await search({ words: [mark] })).map((one) => [one.kind, one.state]);
      expect(await state()).toEqual([["proposal", "proposed"]]);
      await db
        .update(schema.taskProposals)
        .set({ state: "expired", endedAt: new Date() })
        .where(eq(schema.taskProposals.id, id as TaskProposalId));
      expect(await state()).toEqual([["proposal", "not_taken_up"]]);
      expect((await finder().read(inPublic(), id))?.steps).toEqual([]);
    });

    test("of a private channel is told in no public one, and a withdrawn one's deleted words nowhere", async () => {
      const mark = `idea${randomUUID().slice(0, 8)}`;
      await proposal(mark, PRIVATE);
      await proposal(mark, PUBLIC, {
        state: "withdrawn",
        withdrawnReason: "source_deleted",
        endedAt: new Date(),
      });
      expect(await search({ words: [mark] })).toEqual([]);
      expect(await search({ words: [mark] }, inDm())).toHaveLength(1);
    });

    test("[보안] is told with the posts it came from as its sources, and by none of its words once one was deleted", async () => {
      const mark = `idea${randomUUID().slice(0, 8)}`;
      const id = await proposal(mark, PUBLIC, {
        state: "expired",
        endedAt: new Date(),
      });
      const read = async () => {
        const found = await finder().read(inPublic(), id);
        return [found?.title, listed(found?.sources)];
      };
      expect(await read()).toEqual([mark, []]);
      const from = [nextTs(), nextTs()] as const;
      for (const ts of from) {
        await client.query(
          "INSERT INTO task_proposal_sources (proposal_id, workspace_id, team_id, channel_id, ts) VALUES ($1, $2, $3, $4, $5)",
          [id, ws, TEAM, PUBLIC, ts],
        );
      }
      expect(await read()).toEqual([mark, [...from]]);
      await deleted(from[1]);
      expect(await read()).toEqual([null, []]);
      expect(await search({ words: [mark] })).toEqual([]);
    });

    test("[보안] stays its person's where it was made in their DM", async () => {
      const mark = `idea${randomUUID().slice(0, 8)}`;
      const conversationId = randomUUID();
      await db.insert(schema.conversations).values({
        id: conversationId,
        workspaceId: ws,
        agentId,
        kind: "dm",
        personUserId: asker,
      } as never);
      const mine = await proposal(mark, PUBLIC, { conversationId } as never);
      const shared = await proposal(mark, PUBLIC);
      const found = new Map(
        (await search({ words: [mark] }, inDm())).map((one) => [
          one.id,
          one.staysPrivate,
        ]),
      );
      expect(found).toEqual(
        new Map([
          [mine, true],
          [shared, false],
        ]),
      );
    });

    /** One a look-around made, its card in the public channel. */
    async function lookedAround(goal: string, watched: string) {
      const [routine, run, id] = [randomUUID(), randomUUID(), randomUUID()];
      await client.query(
        `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
           schedule, time_zone, installation_id, channel_id, state)
         VALUES ($1, $2, $3, 'r', 'i', '{"kind":"daily","time":"09:00"}',
           'Asia/Seoul', $4, $5, 'on')`,
        [routine, ws, agentId, installationId, PUBLIC],
      );
      await client.query(
        "INSERT INTO routine_runs (id, routine_id, scheduled_at, state, ended_at, place_reads) VALUES ($1, $2, now(), 'ended', now(), '[]')",
        [run, routine],
      );
      await client.query(
        "INSERT INTO look_around_channels (run_id, source_id, channel_id) VALUES ($1, gen_random_uuid(), $2)",
        [run, watched],
      );
      await client.query(
        `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
           routine_run_id, target_key, draft, state, opened_at, expires_at)
         VALUES ($1, $2, $3, 'look_around', $4, $5, $6::jsonb, 'open', now(),
           now() + interval '1 day')`,
        [
          id,
          ws,
          agentId,
          run,
          JSON.stringify([randomUUID(), "number", 1]),
          JSON.stringify({ goal, doneWhen: "d", repository: null }),
        ],
      );
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, body, dedupe_key,
           status, slack_ts)
         VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3,
           'look_around_proposal', $4, '', '{"text":"x"}', $5, 'sent',
           '1700000000.000800')`,
        [ws, agentId, installationId, PUBLIC, `look_around_proposal:${id}`],
      );
      return id;
    }

    test("[보안] made from what another channel said, is told where its card is and to a person alone", async () => {
      const [mine, others] = [`mine${randomUUID()}`, `others${randomUUID()}`];
      await lookedAround(mine, PUBLIC);
      await lookedAround(others, "C0OTHER");
      const elsewhere: WorkPlace = {
        ...inPublic(),
        audiences: [
          { kind: "workspace", slackTeamId: TEAM, channelId: "C0ELSE" },
        ],
      };
      expect(await search({ words: [mine] }, elsewhere)).toHaveLength(1);
      expect(await search({ words: [others] }, elsewhere)).toEqual([]);
      expect(await search({ words: [others] })).toHaveLength(1);
      for (const alone of [inDm(), withAssistant()]) {
        expect(await search({ words: [others] }, alone)).toHaveLength(1);
      }
    });

    test("[보안] so is one of a turn that holds what a package update closed to guests says", async () => {
      const elsewhere: WorkPlace = {
        ...inPublic(),
        audiences: [
          { kind: "workspace", slackTeamId: TEAM, channelId: "C0ELSE" },
        ],
      };
      for (const ofUpdate of [true, false]) {
        const mark = `held${randomUUID()}`;
        const turnId = randomUUID() as ConversationTurnId;
        await proposal(mark, PUBLIC, { turnId });
        await db
          .insert(schema.agentWorkReads)
          .values({ turnId, workId: randomUUID(), channelIds: [], ofUpdate });
        expect(await search({ words: [mark] }, elsewhere)).toHaveLength(
          ofUpdate ? 0 : 1,
        );
        expect(await search({ words: [mark] })).toHaveLength(1);
        expect(await search({ words: [mark] }, inDm())).toHaveLength(1);
      }
    });

    test("[보안] of a thread an owner hid, or made from one, is told nowhere", async () => {
      const mark = `shut${randomUUID().slice(0, 8)}`;
      const hide = (thread: string, topicId: string) =>
        client.query(
          "INSERT INTO hidden_conversations (id, workspace_id, topic_id, slack_team_id, slack_channel_id, slack_thread_ts, state, reason, hider_saw, hidden_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'hidden', 'other', true, now())",
          [ws, topicId, TEAM, PUBLIC, thread],
        );
      const topicId = randomUUID();
      const said = await proposal(mark, PUBLIC, { topicId } as never);
      await client.query(
        "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, '1700000000.000910')",
        [topicId, ws, agentId, channels.get(PUBLIC), TEAM, PUBLIC],
      );
      const found = await lookedAround(mark, PUBLIC);
      await client.query(
        "INSERT INTO task_proposal_sources (proposal_id, workspace_id, team_id, channel_id, ts) VALUES ($1, $2, $3, $4, '1700000000.000920')",
        [found, ws, TEAM, PUBLIC],
      );
      expect(await search({ words: [mark] })).toHaveLength(2);
      await hide("1700000000.000910", topicId);
      expect((await search({ words: [mark] })).map(({ id }) => id)).toEqual([
        found,
      ]);
      expect(await finder().read(inDm(), said)).toBeNull();
      await hide("1700000000.000920", randomUUID());
      expect(await search({ words: [mark] })).toEqual([]);
      expect(await finder().read(inDm(), found)).toBeNull();
    });
  });
});
