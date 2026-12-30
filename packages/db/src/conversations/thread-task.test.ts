import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  formatSurfaceRef,
} from "@werft-ai/contracts";
import {
  type ConversationToolTurn,
  placeSource,
  type SessionViewer,
  type SourceKey,
  type SourcePlace,
  storedSourceSet,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  channelContexts,
  conversations,
  deletedSources,
  sessionLinks,
  sessionShares,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { createPostgresWorkStore } from "./find-work.ts";

const TEAM = "T0BTW";
const CHANNEL = "C0BTW";

// Which session a turn's own thread holds, as the turn's viewer may see it.
describe("the thread's task of a By The Way turn", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const otherWs = randomUUID();
  const userId = randomUUID();
  const installationId = randomUUID();
  const bindingId = randomUUID();
  let agentId: string;
  let release: string;
  let otherAgentId: string;
  let otherRelease: string;
  let thread = 0;

  const agentOf = async (releaseId: string) =>
    (
      await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId))
    )[0]?.agentId as string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    release = await makeFixtureRelease(db, { workspaceId: ws });
    otherRelease = await makeFixtureRelease(db, { workspaceId: ws });
    agentId = await agentOf(release);
    otherAgentId = await agentOf(otherRelease);
    await db
      .insert(workspaces)
      .values({ id: otherWs, slug: `other-${otherWs}`, name: "other" });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "person",
    });
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: "A0BTW",
      teamId: TEAM,
    });
    await db.insert(surfaceBindings).values({
      id: bindingId,
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: CHANNEL,
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }, 60_000);

  afterAll(() => client.close());

  const store = () => createPostgresConversationReadToolStore(db);

  /** A new thread's ts in the channel. */
  const newThread = () => {
    thread += 1;
    return `500.${String(thread).padStart(6, "0")}`;
  };

  /** The agent's own turn in `threadTs`, as admit would hand it over. */
  const turnIn = (
    threadTs: string,
    overrides: Partial<ConversationToolTurn> = {},
  ): ConversationToolTurn => ({
    turnId: conversationTurnIdSchema.parse(randomUUID()),
    workspaceId: ws,
    agentId,
    conversationId: conversationIdSchema.parse(randomUUID()),
    topicId: conversationTopicIdSchema.parse(randomUUID()),
    requester: { kind: "agent", id: agentId },
    installationId,
    place: {
      kind: "channel",
      teamId: TEAM,
      channelId: CHANNEL,
      private: false,
    },
    thread: { teamId: TEAM, channelId: CHANNEL, ts: threadTs },
    ...overrides,
  });

  async function session(
    options: { workspaceId?: string; title?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const workspaceId = options.workspaceId ?? ws;
    await db.insert(sessions).values({
      id,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: userId,
      title: options.title ?? "deploy the docs",
      titleSource: "user",
    });
    return id;
  }

  async function link(
    sessionId: string | null,
    threadTs: string,
    options: {
      channelId?: string;
      agent?: { id: string; release: string };
      createdAt?: Date;
      closed?: boolean;
      revoked?: boolean;
    } = {},
  ): Promise<string> {
    const id = randomUUID();
    const channelId = options.channelId ?? CHANNEL;
    await db.insert(sessionLinks).values({
      id,
      workspaceId: ws,
      ownerId: ws,
      sessionId,
      installationId,
      surfaceBindingId: bindingId,
      surfaceRef: formatSurfaceRef(channelId, threadTs),
      channelId,
      threadId: threadTs,
      openedByTs: threadTs,
      agentId: options.agent?.id ?? agentId,
      releaseId: options.agent?.release ?? release,
      createdAt: options.createdAt ?? new Date(),
      ...(options.closed === true
        ? { closedAt: new Date(), closedReason: "completed" as const }
        : {}),
      ...(options.revoked === true ? { revokedAt: new Date() } : {}),
    });
    return id;
  }

  const taskIn = (turn: ConversationToolTurn, viewer: SessionViewer | null) =>
    store().threadTask({ turn, viewer });

  test("the thread's open link holds the task: its status and name", async () => {
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    expect(await taskIn(turnIn(ts), null)).toEqual({
      sessionId: id,
      title: "deploy the docs",
      titleSources: [],
      status: expect.any(String),
      ended: false,
    });
  });

  test("[보안] a task told of other channels gives its thread no name; one told of none is as any other", async () => {
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    const viewer: SessionViewer = {
      userId,
      apiKeyId: null,
      agentIds: [agentId],
      privateChannels: [],
    };
    for (const [channels, told] of [
      [["C0ELSE"], true],
      [null, true],
      [[], false],
    ] as const) {
      await db
        .update(sessions)
        .set({
          closedToGuests: true,
          toldChannelIds: channels?.slice() ?? null,
        })
        .where(eq(sessions.id, id));
      expect(await taskIn(turnIn(ts), viewer)).toMatchObject({
        sessionId: id,
        title: told ? null : "deploy the docs",
      });
    }
  });

  test("a made title comes with its first turn's sources; past its list it is withheld", async () => {
    const asked = placeSource({ teamId: TEAM, channelId: CHANNEL, ts: "7.1" });
    for (const [titleSource, overflow, title, titleSources] of [
      ["derived", false, "deploy the docs", [asked]],
      ["derived", true, null, []],
      // A title a person gave came from no message.
      ["user", false, "deploy the docs", []],
    ] as const) {
      const ts = newThread();
      const id = await session();
      await link(id, ts);
      await db.update(sessions).set({ titleSource }).where(eq(sessions.id, id));
      await db.insert(schema.turns).values({
        sessionId: id,
        sequence: 1,
        message: "the ask",
        status: "queued",
        sources: storedSourceSet({ direct: [asked], inherited: [], overflow }),
      });
      const task = await taskIn(turnIn(ts), null);
      expect([task?.title, task?.titleSources]).toEqual([
        title,
        [...titleSources],
      ]);
    }
  });

  test("[보안] a made title is told while every post it rests on stands, those before its turn too", async () => {
    const [asked, before] = ["8.1", "8.2"].map((at) =>
      placeSource({ teamId: TEAM, channelId: CHANNEL, ts: at }),
    ) as [SourceKey, SourceKey];
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    await db
      .update(sessions)
      .set({ titleSource: "derived" })
      .where(eq(sessions.id, id));
    await db.insert(schema.turns).values({
      sessionId: id,
      sequence: 1,
      message: "the ask",
      status: "queued",
      sources: storedSourceSet({
        direct: [asked],
        inherited: [before],
        overflow: false,
      }),
    });
    expect(await taskIn(turnIn(ts), null)).toMatchObject({
      title: "deploy the docs",
      titleSources: [asked, before],
    });
    await db.insert(deletedSources).values({
      workspaceId: ws,
      ...(before.place as SourcePlace),
      deletedAt: new Date(),
    });
    expect(await taskIn(turnIn(ts), null)).toMatchObject({
      sessionId: id,
      title: null,
      titleSources: [],
    });
  });

  test("the open link is read before a newer closed one; among closed ones, the newest", async () => {
    const ts = newThread();
    const open = await session({ title: "open" });
    const closedLater = await session({ title: "closed later" });
    await link(open, ts, { createdAt: new Date("2026-12-08T01:00:00.000Z") });
    await link(closedLater, ts, {
      closed: true,
      createdAt: new Date("2026-12-08T02:00:00.000Z"),
    });
    expect((await taskIn(turnIn(ts), null))?.sessionId).toBe(open);

    const done = newThread();
    const older = await session({ title: "older" });
    const newer = await session({ title: "newer" });
    await link(newer, done, {
      closed: true,
      createdAt: new Date("2026-12-08T02:00:00.000Z"),
    });
    await link(older, done, {
      closed: true,
      createdAt: new Date("2026-12-08T01:00:00.000Z"),
    });
    expect((await taskIn(turnIn(done), null))?.sessionId).toBe(newer);
  });

  test("a revoked link keeps the thread blocked: no task", async () => {
    const ts = newThread();
    await link(await session(), ts, { revoked: true });
    expect(await taskIn(turnIn(ts), null)).toBeNull();
  });

  test("another thread's, another channel's and another agent's sessions are not read", async () => {
    const ts = newThread();
    await link(await session(), newThread());
    await link(await session(), ts, { channelId: "C0ELSE" });
    await link(await session(), ts, {
      agent: { id: otherAgentId, release: otherRelease },
    });
    expect(await taskIn(turnIn(ts), null)).toBeNull();
  });

  test("a turn of another workspace, or with no thread or install, reads none", async () => {
    const ts = newThread();
    await link(await session(), ts);
    expect(await taskIn(turnIn(ts, { workspaceId: otherWs }), null)).toBeNull();
    expect(await taskIn(turnIn(ts, { thread: null }), null)).toBeNull();
    expect(await taskIn(turnIn(ts, { installationId: null }), null)).toBeNull();
  });

  test("a session of another workspace the link names is not read: task null, as for none", async () => {
    const ts = newThread();
    await link(await session({ workspaceId: otherWs }), ts);
    expect(await taskIn(turnIn(ts), null)).toBeNull();
  });

  test("a session shared with its person alone is read in their DM, and in no channel, whoever asks", async () => {
    const ts = newThread();
    const dm = { kind: "dm", personUserId: userId } as const;
    const id = await session();
    await link(id, ts);
    await db.insert(sessionShares).values({
      sessionId: id,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
    });
    const viewer = {
      userId,
      apiKeyId: null,
      agentIds: [],
      privateChannels: [],
    };
    expect(await taskIn(turnIn(ts), null)).toBeNull();
    expect(await taskIn(turnIn(ts), viewer)).toBeNull();
    expect(await taskIn(turnIn(ts, { place: dm }), null)).toBeNull();
    expect((await taskIn(turnIn(ts, { place: dm }), viewer))?.sessionId).toBe(
      id,
    );
  });

  test("an open task comes with its open thread in the turn's channel or DM and whether guests see it", async () => {
    const parent = conversationIdSchema.parse(randomUUID());
    await db.insert(channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: TEAM,
      channelId: CHANNEL,
    });
    await db.insert(conversations).values({
      id: parent,
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId: CHANNEL,
    });
    const child = async () => {
      const id = await session();
      await db
        .update(sessions)
        .set({ parentConversationId: parent })
        .where(eq(sessions.id, id));
      return id;
    };
    const here = await child();
    const elsewhere = await child();
    const closed = await child();
    const left = await child();
    const unlinked = await child();
    const ts = newThread();
    await link(here, newThread(), { closed: true });
    await link(here, ts);
    await link(elsewhere, newThread(), { channelId: "C0OTHER" });
    await link(closed, newThread(), { closed: true });
    await link(left, newThread(), { revoked: true });
    await db
      .update(sessions)
      .set({ closedToGuests: true })
      .where(eq(sessions.id, elsewhere));
    const listed = async (turn: ConversationToolTurn) =>
      Object.fromEntries(
        (
          await store().openTasks({
            turn: { ...turn, conversationId: parent },
            viewer: {
              userId,
              apiKeyId: null,
              agentIds: [agentId],
              privateChannels: [],
            },
            limit: 20,
          })
        ).map((task) => [task.sessionId, [task.threadTs, task.closedToGuests]]),
      );
    const { [left]: detached, ...tasks } = await listed(turnIn(newThread()));
    // Whether it is listed is another rule's: its old thread is never its link.
    expect(detached?.[0] ?? null).toBeNull();
    expect(tasks).toEqual({
      [here]: [ts, false],
      [elsewhere]: [null, true],
      [closed]: [null, false],
      [unlinked]: [null, false],
    });
    // Another install's channel of the same name is not this one.
    expect(
      (await listed(turnIn(ts, { installationId: randomUUID() })))[here],
    ).toEqual([null, false]);
  });

  test("a session the cleanup of unused sessions hid is no task until it is restored", async () => {
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    const viewer = {
      userId,
      apiKeyId: null,
      agentIds: [],
      privateChannels: [],
    };
    expect((await taskIn(turnIn(ts), viewer))?.sessionId).toBe(id);
    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db, { sessionId: id, workspaceId: ws, state });
      expect(await taskIn(turnIn(ts), viewer), state).toBeNull();
      expect(await taskIn(turnIn(ts), null), state).toBeNull();
    }
    await seedSessionCleanup(db, {
      sessionId: id,
      workspaceId: ws,
      state: "restored",
    });
    expect((await taskIn(turnIn(ts), viewer))?.sessionId).toBe(id);
  });

  test("a task's turns whose answer or failure Slack did not delete are told, of the turns asked for", async () => {
    const appRowId = randomUUID();
    await db.insert(slackApps).values({
      id: appRowId,
      workspaceId: ws,
      kind: "agent",
      agentId,
      state: "created",
      appId: "A0BTW",
      clientId: "1.btw",
      redirectUrl: "https://example.invalid/slack/callback",
      eventsState: "verified",
    });
    const ts = newThread();
    const id = await session();
    const linkId = await link(id, ts);
    const reply = (
      turn: number,
      text: string,
      kind: "reply" | "failure_notice" | "channel_notice" = "reply",
    ) =>
      db.insert(slackOutbox).values({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        slackAppId: appRowId,
        installationId,
        kind,
        channelId: CHANNEL,
        threadTs: ts,
        sessionId: id,
        sessionLinkId: linkId,
        body: { text },
        dedupeKey: `${kind}:${linkId}:${turn}`,
        sourcesTurn: turn,
        status: "sent",
        slackTs: `1700000001.00000${turn}`,
      });
    await reply(3, "of a turn");
    await reply(4, "it failed", "failure_notice");
    await reply(5, "about the turn", "channel_notice");
    await reply(6, "left up");
    await db.insert(schema.turns).values(
      [3, 4, 5, 6].map((sequence) => ({
        sessionId: id,
        sequence,
        message: "the ask",
        status: "completed" as const,
      })),
    );
    const toldOf = async (turnIds: string[], sessionId = id) =>
      [
        ...(
          await createPostgresWorkStore(db).turnSources({
            workspaceId: ws,
            sessionId,
            turnIds,
          })
        ).keys(),
      ].sort();
    expect(await toldOf(["3", "4", "5", "6"])).toEqual(["3", "4", "5", "6"]);
    for (const turn of [3, 4, 5]) {
      await db.insert(deletedSources).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: `1700000001.00000${turn}`,
        deletedAt: new Date(),
      });
    }
    expect(await toldOf(["3", "4", "5", "6"])).toEqual(["5", "6"]);
    expect(await toldOf(["4", "6"])).toEqual(["6"]);
    expect(await toldOf([])).toEqual([]);
    expect(await toldOf(["6"], await session())).toEqual([]);
  });
});
