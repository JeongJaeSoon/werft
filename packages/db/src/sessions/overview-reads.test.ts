import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationId,
  ConversationTurnId,
  CountSessionsQuery,
} from "@werft-ai/contracts";
import { InvalidCursorError, type OverviewReader } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { hiddenConversations } from "../conversations/schema-hidden-conversations.ts";
import {
  createPostgresOverviewStore,
  createPostgresSessionReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  clearSessionCleanup,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";

let client: PGlite;
let db: Database;

const ws = randomUUID();
const person = {
  owner: randomUUID(),
  keeper: randomUUID(),
  asker: randomUUID(),
  left: randomUUID(),
};
type Who = keyof typeof person;
const agent = { mine: "", other: "" };
const release = { mine: "", other: "" };
const place = {
  open: randomUUID(),
  shut: randomUUID(),
  dm: randomUUID(),
  far: randomUUID(),
};

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000);
// The reader's day began three hours ago.
const since = ago(180).toISOString();

const session = new Map<string, string>();
const nameOf = (id: string) =>
  [...session].find(([, known]) => known === id)?.[0] ?? id;

type Turn = [status: string, endedMinutesAgo: number | null];
type Task = {
  turns: Turn[];
  /** How many minutes ago it asked a person, and whether that still waits. */
  asked?: [minutes: number, open: boolean];
  status?: "idle" | "failed" | "stopped" | "running" | "queued";
  closed?: boolean;
  of?: keyof typeof release;
  by?: Who | null;
  parent?: keyof typeof place;
  alone?: boolean;
};

async function task(name: string, of: Task) {
  const id = randomUUID();
  session.set(name, id);
  await db.insert(schema.sessions).values({
    id,
    ownerId: ws,
    workspaceId: ws,
    title: name,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: of.by === null ? null : person[of.by ?? "asker"],
    agentReleaseId: release[of.of ?? "mine"],
    parentConversationId: of.parent === undefined ? null : place[of.parent],
    status: of.status ?? "idle",
    ...(of.closed ? { admissionState: "closed" as const } : {}),
    createdAt: ago(600),
    lastTurnAt: ago(Math.min(600, ...of.turns.map(([, at]) => at ?? 600))),
    ...sessionPinColumns(),
  });
  if (of.alone) {
    await db.insert(schema.sessionShares).values({
      sessionId: id,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
    });
  }
  let turnId = 0;
  for (const [index, [status, endedAgo]] of of.turns.entries()) {
    const [row] = await db
      .insert(schema.turns)
      .values({
        sessionId: id,
        sequence: index + 1,
        message: "what was asked",
        status,
        endedAt: endedAgo === null ? null : ago(endedAgo),
      })
      .returning({ id: schema.turns.id });
    turnId = Number(row?.id);
  }
  if (of.asked === undefined) return;
  const [minutes, open] = of.asked;
  const attemptId = `attempt-${id}`;
  await db.insert(schema.attempts).values({
    id: attemptId,
    sessionId: id,
    executionId: `execution-${id}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
    state: "ended",
    leaseExpiresAt: ago(-60),
  });
  await db.insert(schema.pendingRequests).values({
    requestId: `toolu_${randomUUID()}`,
    sessionId: id,
    turnId,
    attemptId,
    kind: "question",
    payload: { questions: [] },
    inputHash: "h",
    createdAt: ago(minutes),
    expiresAt: ago(-600),
    ...(open ? { parkedAt: ago(minutes) } : { resolvedAt: ago(minutes - 1) }),
  });
}

async function reply(
  at: keyof typeof place,
  minutesAgo: number,
  decision = "reply",
) {
  const id = randomUUID() as ConversationTurnId;
  await db.insert(schema.conversationTurns).values({
    id,
    workspaceId: ws,
    agentId: at === "far" ? agent.other : agent.mine,
    conversationId: place[at] as ConversationId,
    origin: "m2",
    state: "decided",
    decision: decision as "reply",
    answerText: "an answer no list repeats",
    requesterKind: "user",
    requesterId: person.asker,
    createdAt: ago(minutesAgo),
    endedAt: ago(minutesAgo),
  });
  return id;
}

const replyId = {} as Record<
  "open" | "earlier" | "shut" | "dm" | "far" | "silent" | "before",
  ConversationTurnId
>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await db
    .insert(schema.workspaces)
    .values({ id: ws, slug: "overview", name: "Overview" });
  for (const [who, id] of Object.entries(person)) {
    await db.insert(schema.users).values({
      id,
      email: `${who}@example.invalid`,
      displayName: `The ${who}`,
    });
    await db.insert(schema.memberships).values({
      workspaceId: ws,
      userId: id,
      role: who === "owner" ? "owner" : "member",
      disabledAt: who === "left" ? new Date() : null,
    });
  }
  for (const which of ["mine", "other"] as const) {
    release[which] = await makeFixtureRelease(db, { workspaceId: ws });
    const [row] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, release[which]));
    agent[which] = String(row?.agentId);
    await db
      .update(schema.agents)
      .set({ name: which })
      .where(eq(schema.agents.id, agent[which]));
  }
  await db.insert(schema.agentAdmins).values(
    // Nobody waits on an owner who left.
    [person.keeper, person.left].map((userId) => ({
      workspaceId: ws,
      agentId: agent.mine,
      userId,
    })),
  );
  // The asker may use `other`, as every member may, and is none of its staff.
  const installationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0OVER",
    teamId: "T0OVER",
  });
  for (const [at, channelId, surfaceKind, of] of [
    ["open", "C0OPEN", "public_channel", "mine"],
    ["shut", "C0SHUT", "private_channel", "mine"],
    ["far", "C0FAR", "public_channel", "other"],
  ] as const) {
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId: agent[of],
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    await db.insert(schema.channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: "T0OVER",
      channelId,
    });
    await db.insert(schema.conversations).values({
      id: place[at],
      workspaceId: ws,
      agentId: agent[of],
      kind: "channel",
      teamId: "T0OVER",
      channelId,
    });
  }
  await db.insert(schema.conversations).values({
    id: place.dm,
    workspaceId: ws,
    agentId: agent.mine,
    kind: "dm",
    personUserId: person.asker,
  });

  await task("done", { turns: [["completed", 100]] });
  await task("done twice", {
    turns: [
      ["completed", 100],
      ["completed", 90],
    ],
  });
  await task("failed, then done", {
    turns: [
      ["failed", 100],
      ["completed", 90],
    ],
  });
  await task("done, then its queued message taken back", {
    turns: [
      ["completed", 100],
      ["cancelled", 90],
    ],
  });
  await task("done, then closed", {
    turns: [["completed", 100]],
    status: "stopped",
    closed: true,
  });
  await task("done after asking", {
    turns: [["completed", 100]],
    asked: [110, false],
  });
  await task("done after asking the day before", {
    turns: [["completed", 100]],
    asked: [240, false],
  });
  await task("done the day before", { turns: [["completed", 200]] });
  await task("failed", { turns: [["failed", 80]], status: "failed" });
  await task("ended unknown", {
    turns: [["outcome_unknown", 80]],
    status: "stopped",
  });
  await task("done, then failed", {
    turns: [
      ["completed", 100],
      ["failed", 80],
    ],
    status: "failed",
  });
  await task("failed the day before", {
    turns: [["failed", 200]],
    status: "failed",
  });
  await task("stopped by a person", {
    turns: [
      ["completed", 100],
      ["interrupted", 90],
    ],
  });
  await task("gave up its place", {
    turns: [
      ["interrupted", 90],
      ["queued", null],
    ],
    status: "queued",
  });
  await task("goes on", {
    turns: [
      ["completed", 100],
      ["running", null],
    ],
    status: "running",
  });
  await task("waits long", {
    turns: [["interrupted", 31]],
    asked: [31, true],
  });
  await task("waits long, asked by one who left", {
    turns: [["interrupted", 50]],
    asked: [50, true],
    by: "left",
  });
  await task("waits long, asked by no person", {
    turns: [["completed", 45]],
    asked: [45, true],
    by: null,
  });
  await task("waits a little", {
    turns: [["interrupted", 29]],
    asked: [29, true],
  });
  // What only some may see, one of each result.
  for (const [name, over] of [
    ["alone", { alone: true }],
    ["in a private channel", { parent: "shut" }],
    ["in a DM", { parent: "dm" }],
  ] as const) {
    await task(`done ${name}`, { turns: [["completed", 5]], ...over });
    await task(`failed ${name}`, {
      turns: [["failed", 5]],
      status: "failed",
      ...over,
    });
    await task(`waits ${name}`, {
      turns: [["interrupted", 170]],
      asked: [170, true],
      ...over,
    });
    await task(`runs ${name}`, {
      turns: [["running", null]],
      status: "running",
      ...over,
    });
  }
  await task("done by the other", { turns: [["completed", 20]], of: "other" });
  await task("failed by the other", {
    turns: [["failed", 70]],
    status: "failed",
    of: "other",
  });
  await task("the other waits long", {
    turns: [["interrupted", 60]],
    asked: [60, true],
    of: "other",
    by: "owner",
  });

  replyId.open = await reply("open", 40);
  replyId.earlier = await reply("open", 60);
  replyId.shut = await reply("shut", 3);
  replyId.dm = await reply("dm", 2);
  replyId.far = await reply("far", 30);
  replyId.silent = await reply("open", 1, "no_reply");
  replyId.before = await reply("open", 200);

  let madeAt = Date.now();
  for (const [name, of, pausedReason, shared] of [
    ["missed", "mine", "misses", false],
    ["ignored", "mine", "ignored", false],
    ["team changed", "other", "managing_team_changed", false],
    ["channel shared", "mine", "person", true],
    ["paused by a person", "mine", "person", false],
    ["on", "mine", null, false],
  ] as const) {
    await db.insert(schema.routines).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId: agent[of],
      name,
      instructions: "look at the builds",
      schedule: { kind: "daily", time: "09:00" as never },
      timeZone: "Asia/Seoul" as never,
      installationId,
      channelId: "C0OPEN",
      state: pausedReason === null ? "on" : "paused",
      pausedReason,
      ...(pausedReason === "ignored"
        ? {
            kind: "look_around" as const,
            sources: [{ kind: "channel" }] as never,
          }
        : {}),
      channelSharedAt: shared ? new Date() : null,
      createdAt: new Date(madeAt++),
    });
  }
}, 60_000);

afterAll(() => client.close());

const readerOf = (who: Who, presentIn: string[] = []): OverviewReader => ({
  workspaceId: ws,
  userId: person[who],
  everyAgent: who === "owner",
  viewer: {
    userId: person[who],
    apiKeyId: null,
    agentIds: [agent.mine, agent.other],
    privateChannels: presentIn,
  },
  conversationViewer: {
    userId: person[who],
    agentIds: [agent.mine, agent.other],
    presentIn,
  },
});
const store = () => createPostgresOverviewStore(db);
const queryOf = (reader: OverviewReader, filter: CountSessionsQuery) => ({
  ...filter,
  ...(reader.everyAgent ? {} : { relation: "assigned" as const }),
});
const listOf = async (reader: OverviewReader, filter: CountSessionsQuery) =>
  (
    await createPostgresSessionReader(db).listSessions(
      ws,
      { ...queryOf(reader, filter), limit: 100 },
      reader.viewer,
    )
  ).items;
const namesOf = (items: { id: string }[]) =>
  items.map(({ id }) => nameOf(id)).sort();
const repliesOf = async (reader: OverviewReader, agentId: string | null) =>
  (
    await store().replies(reader, {
      since,
      agentId,
      cursor: undefined,
      limit: 100,
    })
  ).items.map(({ item }) => item.id);

const FINISHED = [
  "done",
  "done after asking",
  "done after asking the day before",
  "done twice",
  "done, then closed",
  "done, then its queued message taken back",
  "failed, then done",
];
const FAILED = ["done, then failed", "ended unknown", "failed"];

describe("the overview", () => {
  test("finished and failed are the last turn's result of the sessions at rest, each once", async () => {
    const reader = readerOf("keeper");
    const { day } = await store().read(reader, since);
    expect(namesOf(await listOf(reader, { finished_since: since }))).toEqual(
      FINISHED,
    );
    expect(namesOf(await listOf(reader, { failed_since: since }))).toEqual(
      FAILED,
    );
    expect(day).toMatchObject({
      finished: FINISHED.length,
      failed: FAILED.length,
      running: 1,
      queued: 1,
    });
  });

  test("a finished session that asked a person since then is marked, and left out of those that asked nobody", async () => {
    const reader = readerOf("keeper");
    const { day } = await store().read(reader, since);
    const items = await listOf(reader, { finished_since: since });
    expect(namesOf(items.filter((item) => item.asked_person))).toEqual([
      "done after asking",
    ]);
    expect(day.finished_without_asking).toBe(items.length - 1);
    const [other] = await listOf(reader, { failed_since: since });
    expect(other).not.toHaveProperty("asked_person");
  });

  test.each([
    ["owner", "a workspace owner"],
    ["keeper", "an agent's manager"],
    ["asker", "a member who staffs nothing"],
  ] as const)(
    "%s: every figure is as long as the list it opens",
    async (who) => {
      for (const presentIn of [[], [place.shut]]) {
        const reader = readerOf(who, presentIn);
        const read = await store().read(reader, since);
        const long = await listOf(reader, { long_wait: "true" });
        expect(read.long_waits.sessions).toBe(long.length);
        for (const of of [null, ...read.agents]) {
          const figures = of ?? read.day;
          const agentId = of?.agent.id;
          const only = agentId === undefined ? {} : { agent_id: agentId };
          for (const [figure, filter] of [
            ["finished", { finished_since: since }],
            ["failed", { failed_since: since }],
            ["running", { status: "running" }],
          ] as const) {
            expect(
              (await listOf(reader, { ...filter, ...only })).length,
              `${figure} of ${of?.agent.name ?? "all"}`,
            ).toBe(figures[figure]);
          }
          expect(await repliesOf(reader, agentId ?? null)).toHaveLength(
            figures.replies,
          );
        }
        expect(await listOf(reader, { status: "queued" })).toHaveLength(
          read.day.queued,
        );
      }
    },
  );

  test("the list's own count agrees with the list under each filter", async () => {
    const reader = readerOf("keeper");
    for (const [filter, length] of [
      [{ finished_since: since }, FINISHED.length],
      [{ failed_since: since }, FAILED.length],
      [{ long_wait: "true" }, 3],
    ] as const) {
      const { total } = await createPostgresSessionReader(db).countSessions(
        ws,
        queryOf(reader, filter),
        reader.viewer,
      );
      expect(total).toBe(length);
    }
  });

  test("nothing of a session or conversation the reader may not see is counted, named or dated", async () => {
    const keeper = await store().read(readerOf("keeper"), since);
    const seen = JSON.stringify(keeper);
    expect(seen).not.toContain(agent.other);
    // The newest work is alone, in the private channel and in the DM.
    expect(keeper.agents).toEqual([
      expect.objectContaining({
        agent: { id: agent.mine, name: "mine" },
        last_active_at: ago(29).toISOString(),
      }),
    ]);
    expect(keeper.long_waits).toEqual({
      sessions: 3,
      oldest_at: ago(50).toISOString(),
      people: [
        { user_id: person.keeper, display_name: "The keeper", sessions: 2 },
        { user_id: person.asker, display_name: "The asker", sessions: 1 },
      ],
    });
    expect(await repliesOf(readerOf("keeper"), null)).toEqual([
      replyId.open,
      replyId.earlier,
    ]);
    const present = await store().read(readerOf("keeper", [place.shut]), since);
    expect(present.day).toMatchObject({
      finished: FINISHED.length + 1,
      failed: FAILED.length + 1,
      running: 2,
      replies: 3,
    });
    expect(present.long_waits.sessions).toBe(4);
    expect(present.agents[0]?.last_active_at).toBe(ago(3).toISOString());
  });

  test("an owner reads every agent's, the ones at work first", async () => {
    const owner = await store().read(readerOf("owner"), since);
    expect(owner.agents.map((row) => row.agent.name)).toEqual([
      "mine",
      "other",
    ]);
    expect(owner.day).toMatchObject({
      finished: FINISHED.length + 1,
      failed: FAILED.length + 1,
      replies: 3,
    });
    expect(owner.long_waits.people.map((row) => row.display_name)).toContain(
      "The owner",
    );
    expect(await repliesOf(readerOf("owner"), agent.other)).toEqual([
      replyId.far,
    ]);
  });

  test("a routine a person paused is no stopped one, nor is another agent's", async () => {
    const stopped = async (who: Who) =>
      (await store().read(readerOf(who), since)).stopped_routines.map(
        ({ name, paused_reason }) => [name, paused_reason],
      );
    const mine = [
      ["missed", "misses"],
      ["ignored", "ignored"],
      ["channel shared", "channel_shared"],
    ];
    expect(await stopped("keeper")).toEqual(mine);
    expect(await stopped("owner")).toEqual([
      ...mine.slice(0, 2),
      ["team changed", "managing_team_changed"],
      ...mine.slice(2),
    ]);
  });

  test("a stopped routine says who alone reads its name as written", async () => {
    const named = eq(schema.routines.name, "missed");
    const shownTo = async () =>
      (await store().read(readerOf("keeper"), since)).stopped_routines.find(
        ({ name }) => name === "missed",
      )?.nameShownTo;
    try {
      expect(await shownTo()).toBeNull();
      await db
        .update(schema.routines)
        .set({ nameByUserId: person.asker })
        .where(named);
      expect(await shownTo()).toBe(person.asker);
      await db
        .update(schema.routines)
        .set({ nameHiddenFromWriter: true })
        .where(named);
      expect(await shownTo()).toBeNull();
    } finally {
      await db
        .update(schema.routines)
        .set({ nameByUserId: null, nameHiddenFromWriter: false })
        .where(named);
    }
  });

  test("a guest is told of no routine made of a package update, a member as before", async () => {
    const owner = readerOf("owner");
    const guest = { publicIn: [], dms: false };
    const named = eq(schema.routines.name, "missed");
    const seenBy = async (viewer: typeof owner.viewer) =>
      (await store().read({ ...owner, viewer }, since)).stopped_routines.map(
        ({ name }) => name,
      );
    const all = ["missed", "ignored", "team changed", "channel shared"];
    const told = { work_id: randomUUID(), channel_ids: [], told_words: true };
    expect(await seenBy({ ...owner.viewer, guest })).toEqual(all);
    await db
      .update(schema.routines)
      .set({ toldUpdates: [told] })
      .where(named);
    try {
      expect(await seenBy(owner.viewer)).toEqual(all);
      expect(await seenBy({ ...owner.viewer, guest })).toEqual(
        all.filter((name) => name !== "missed"),
      );
    } finally {
      await db.update(schema.routines).set({ toldUpdates: null }).where(named);
    }
  });

  test("someone inside an agent without staffing it is told nothing of it", async () => {
    expect(await store().read(readerOf("asker"), since)).toMatchObject({
      day: { finished: 0, failed: 0, replies: 0, running: 0, queued: 0 },
      agents: [],
      long_waits: { sessions: 0 },
      stopped_routines: [],
    });
  });

  test("an archived agent is not listed, nor its stopped routines", async () => {
    const other = eq(schema.agents.id, agent.other);
    const [before] = await db.select().from(schema.agents).where(other);
    await db.update(schema.agents).set({ status: "archived" }).where(other);
    try {
      const read = await store().read(readerOf("owner"), since);
      expect(read.agents.map((row) => row.agent.name)).toEqual(["mine"]);
      expect(read.stopped_routines).toHaveLength(3);
    } finally {
      await db
        .update(schema.agents)
        .set({ status: before?.status })
        .where(other);
    }
  });

  test("a guest is told nobody's name with the replies", async () => {
    const owner = readerOf("owner");
    const guest = { publicIn: [], dms: false };
    const { people } = await store().replies(
      { ...owner, viewer: { ...owner.viewer, guest } },
      { since, agentId: null, cursor: undefined, limit: 100 },
    );
    expect(people).toEqual([]);
  });

  test("a session put away is counted nowhere", async () => {
    const reader = readerOf("keeper");
    const before = await store().read(reader, since);
    const at = { sessionId: String(session.get("done")), workspaceId: ws };
    await seedSessionCleanup(db, { ...at, state: "deleted" });
    try {
      expect((await store().read(reader, since)).day.finished).toBe(
        before.day.finished - 1,
      );
    } finally {
      await clearSessionCleanup(db, at.sessionId);
    }
  });

  test("a hidden conversation's replies are neither counted nor listed", async () => {
    const reader = readerOf("keeper");
    const topicId = randomUUID();
    await db.insert(schema.conversationTopics).values({
      id: topicId,
      workspaceId: ws,
      agentId: agent.mine,
      conversationId: place.open,
      slackTeamId: "T0OVER",
      slackChannelId: "C0OPEN",
      conversationKind: "channel",
      slackThreadTs: "1.000001",
    } as never);
    await db
      .update(schema.conversationTurns)
      .set({ topicId: topicId as never })
      .where(eq(schema.conversationTurns.id, replyId.open));
    await db.insert(hiddenConversations).values({
      id: randomUUID(),
      workspaceId: ws,
      topicId: topicId as never,
      slackTeamId: "T0OVER",
      slackChannelId: "C0OPEN",
      slackThreadTs: "1.000001",
      state: "hidden",
      reason: "other",
      hiddenByUserId: person.owner,
      hiderSaw: true,
      hiddenAt: new Date(),
    });
    try {
      expect(await repliesOf(reader, null)).toEqual([replyId.earlier]);
      expect((await store().read(reader, since)).day.replies).toBe(1);
    } finally {
      await db.delete(hiddenConversations);
    }
  });

  test("replies page on by the time they were given, and name who asked", async () => {
    const page = (cursor: string | undefined) =>
      store().replies(readerOf("owner"), {
        since,
        agentId: null,
        cursor,
        limit: 2,
      });
    const first = await page(undefined);
    expect(first.items.map(({ item }) => item.id)).toEqual([
      replyId.far,
      replyId.open,
    ]);
    expect(first.people).toEqual([
      { user_id: person.asker, display_name: "The asker", active: true },
    ]);
    const second = await page(first.nextCursor ?? undefined);
    expect(second.items.map(({ item }) => item.id)).toEqual([replyId.earlier]);
    expect(second.nextCursor).toBeNull();
    expect(page("not-a-cursor")).rejects.toBeInstanceOf(InvalidCursorError);
  });
});
