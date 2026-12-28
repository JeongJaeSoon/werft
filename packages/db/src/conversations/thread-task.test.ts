import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
  formatSurfaceRef,
} from "@werft-ai/contracts";
import {
  type ConversationToolTurn,
  createConversationReadTools,
  READ_TOOL_DATA_NOTE,
  type SessionViewer,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { encodeEventCursor } from "../cursors.ts";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  channelContexts,
  conversations,
  deletedSources,
  events,
  sessionEventArchives,
  sessionLinks,
  sessionOutcomes,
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

const TEAM = "T0BTW";
const CHANNEL = "C0BTW";

// read_task_progress's side of the database: which session a turn's own
// thread holds, as the turn's viewer may see it.
describe("the thread's task a By The Way turn reads", () => {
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
    store().threadTask({ turn, viewer, events: 30 });

  test("the thread's open link holds the task: its status, name and owner, all its events when few", async () => {
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    for (let i = 0; i < 3; i++) {
      await db.insert(events).values({
        sessionId: id,
        type: "status",
        payload: { phase: "running" },
      });
    }
    expect(await taskIn(turnIn(ts), null)).toEqual({
      sessionId: id,
      ownerId: ws,
      title: "deploy the docs",
      titleSources: [],
      status: expect.any(String),
      createdAt: expect.any(Date),
      told: false,
      ended: false,
      eventsAfter: undefined,
    });
  });

  test("[보안] a task told of other channels gives its thread no name, and says it was; one told of none is as any other", async () => {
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
        told,
      });
    }
  });

  test("with more than 30 events, the cursor is the one just before the newest 30", async () => {
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    const ids: number[] = [];
    for (let i = 0; i < 35; i++) {
      const [row] = await db
        .insert(events)
        .values({
          sessionId: id,
          type: "status",
          payload: { phase: "running" },
        })
        .returning({ id: events.id });
      ids.push(row?.id as number);
    }
    expect((await taskIn(turnIn(ts), null))?.eventsAfter).toBe(
      encodeEventCursor(ids[4] as number),
    );
  });

  test("with no more than 30 stored and some archived, the cursor is the last archived one", async () => {
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    await db.insert(sessionEventArchives).values({
      sessionId: id,
      fromId: 1,
      throughId: 7,
      objectKey: `archives/${id}/1`,
      versionId: "v1",
      sha256: createHash("sha256").update(id).digest("hex"),
      eventCount: 7,
      bytes: 700,
      lastCreatedAt: new Date(),
      lastOccurredAt: new Date(),
    });
    expect((await taskIn(turnIn(ts), null))?.eventsAfter).toBe(
      encodeEventCursor(7),
    );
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

  test("an open task comes with its open thread in the turn's channel or DM, whether guests see it, and its newest pull request", async () => {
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
    const pullRequest = (
      sessionId: string,
      number: number,
      state: "open" | "merged" | "closed",
    ) =>
      db.insert(sessionOutcomes).values({
        id: randomUUID(),
        ownerId: ws,
        sessionId,
        type: "github_pull_request",
        url: `https://github.com/acme/app/pull/${number}`,
        state,
        stateChangedAt: new Date(number * 1000),
        createdAt: new Date(number * 1000),
      });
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
    await pullRequest(here, 2, "open");
    await pullRequest(here, 1, "closed");
    await pullRequest(elsewhere, 3, "merged");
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
        ).map((task) => [
          task.sessionId,
          [task.threadTs, task.closedToGuests, task.pullRequest],
        ]),
      );
    const { [left]: detached, ...tasks } = await listed(turnIn(newThread()));
    // Whether it is listed is another rule's: its old thread is never its link.
    expect(detached?.[0] ?? null).toBeNull();
    expect(tasks).toEqual({
      [here]: [ts, false, "open"],
      [elsewhere]: [null, true, "merged"],
      [closed]: [null, false, null],
      [unlinked]: [null, false, null],
    });
    // Another install's channel of the same name is not this one.
    expect(
      (await listed(turnIn(ts, { installationId: randomUUID() })))[here],
    ).toEqual([null, false, "open"]);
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

  test("the replies of a task's turns are the ones Slack took in the turn's own thread, of the turns asked for", async () => {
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
    const here = await link(id, ts);
    const elsewhere = await link(id, newThread(), { closed: true });
    const reply = (
      linkId: string,
      turn: number,
      text: string,
      status: "sent" | "pending" = "sent",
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
        status,
        slackTs: status === "sent" ? `1700000001.00000${turn}` : null,
      });
    await reply(here, 1, "posted here");
    await reply(here, 2, "not posted yet", "pending");
    await reply(here, 3, "of a turn not asked for");
    await reply(elsewhere, 1, "posted elsewhere");
    const posted = (turnIds: string[], channelId = CHANNEL) =>
      store().postedReplies({
        turn: turnIn(ts, { thread: { teamId: TEAM, channelId, ts } }),
        sessionId: id,
        turnIds,
      });
    expect(await posted(["1", "2"])).toEqual(["posted here"]);
    expect(await posted([])).toEqual([]);
    // The same time in another channel is another thread.
    expect(await posted(["1"], "C0OTHER")).toEqual([]);

    // Which of its turns' answers and failures Slack deleted from a thread.
    await reply(here, 4, "it failed", "sent", "failure_notice");
    await reply(here, 5, "about the turn", "sent", "channel_notice");
    await reply(here, 6, "left up");
    const deletedOf = (turnIds: string[], sessionId = id) =>
      store().deletedReplyTurns({ sessionId, turnIds });
    expect(await deletedOf(["3", "4", "5", "6"])).toEqual([]);
    for (const turn of [3, 4, 5]) {
      await db.insert(deletedSources).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: `1700000001.00000${turn}`,
        deletedAt: new Date(),
      });
    }
    expect((await deletedOf(["3", "4", "5", "6"])).sort()).toEqual(["3", "4"]);
    expect(await deletedOf(["4", "6"])).toEqual(["4"]);
    expect(await deletedOf([])).toEqual([]);
    expect(await deletedOf(["3"], await session())).toEqual([]);
  });

  test("a By The Way turn reads its thread's task and last steps through the session reader", async () => {
    const ts = newThread();
    const id = await session();
    await link(id, ts);
    const steps = [
      { type: "assistant", payload: { type: "assistant", text: "Building." } },
      {
        type: "tool_use",
        payload: {
          type: "assistant",
          tool_call: { id: "t1", name: "Bash", input: {} },
        },
      },
      { type: "status", payload: { phase: "running" } },
    ];
    for (const step of steps) {
      await db.insert(events).values({ sessionId: id, ...step });
    }
    const turn = turnIn(ts);
    const real = store();
    const tools = createConversationReadTools({
      store: {
        ...real,
        admit: async () => ({ outcome: "admitted", turn }),
        // The turn is no row here.
        askersOf: async () => ({ kind: "none" }),
        addDirectSources: async () => true,
        markInternalRead: async () => true,
      },
      threads: {} as never,
      door: {} as never,
      contexts: { sharing: async () => "internal" } as never,
      events: createPostgresSessionReader(db),
      sharingOf: {} as never,
    });
    const answered = await tools.call({
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
      turnId: turn.turnId,
      leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      tool: "read_task_progress",
    });
    if (answered.outcome !== "read") throw new Error(answered.outcome);
    const shown = JSON.parse(answered.text) as Record<string, unknown>;
    expect(shown).toMatchObject({
      note: READ_TOOL_DATA_NOTE,
      read: "task_progress",
      task: { task_id: id, name: "deploy the docs" },
    });
    expect(
      (shown.events as { kind: string }[]).map((step) => step.kind),
    ).toEqual(["said", "tool", "status"]);
    expect(shown.events).toMatchObject([
      { kind: "said", text: "Building." },
      { kind: "tool", name: "Bash" },
      { kind: "status", phase: "running" },
    ]);
  });
});
