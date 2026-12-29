import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationId, ConversationTurnId } from "@werft-ai/contracts";
import {
  type ConversationViewer,
  InvalidCursorError,
  type SessionViewer,
  type TimelineEvent,
  type TimelineWindow,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTimelineStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentReleases,
  agentUsage,
  channelContexts,
  conversations,
  conversationTurns,
  deletedSources,
  memberships,
  pendingRequests,
  sessionLinks,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
  workspaces,
} from "../schema.ts";
import {
  clearSessionCleanup,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";

describe("the home timeline's events", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const reader = randomUUID();
  const keeper = randomUUID();
  const base = Math.floor(Date.now() / 1000) * 1000 - 3_600_000;
  const at = (second: number) => new Date(base + second * 1000);
  const iso = (second: number) => at(second).toISOString();
  const channel = {
    open: randomUUID(),
    closed: randomUUID(),
    dm: randomUUID(),
  };
  const session = {
    edge: randomUUID(),
    open: randomUUID(),
    agent: randomUUID(),
    public: randomUUID(),
    private: randomUUID(),
    dm: randomUUID(),
    preview: randomUUID(),
    linked: randomUUID(),
  };
  const reply = {
    open: randomUUID(),
    closed: randomUUID(),
    dm: randomUUID(),
    silent: randomUUID(),
  };
  const turnId = {} as Record<
    | "edge"
    | "late"
    | "done"
    | "failed"
    | "stopped"
    | "running"
    | "agent"
    | "private"
    | "dm"
    | "preview"
    | "linked",
    string
  >;
  const requestId = {
    open: `toolu_${randomUUID()}`,
    public: `toolu_${randomUUID()}`,
    private: `toolu_${randomUUID()}`,
  };
  let agentId = "";
  let releaseId = "";

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(workspaces).values({ id: ws, slug: "ws-tl", name: "ws" });
    for (const id of [reader, keeper]) {
      await db.insert(users).values({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "person",
      });
      await db
        .insert(memberships)
        .values({ workspaceId: ws, userId: id, role: "member" });
    }
    releaseId = await makeFixtureRelease(db, { workspaceId: ws });
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    agentId = release?.agentId ?? "";
    await db
      .insert(agentAdmins)
      .values({ workspaceId: ws, agentId, userId: keeper });
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: "A0TL",
      teamId: "T0TL",
    });
    const binding: Record<string, string> = {};
    for (const [channelId, surfaceKind] of [
      ["C0OPEN", "public_channel"],
      ["C0SHUT", "private_channel"],
    ] as const) {
      binding[channelId] = randomUUID();
      await db.insert(surfaceBindings).values({
        id: binding[channelId],
        workspaceId: ws,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind,
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
    }
    for (const [id, channelId] of [
      [channel.open, "C0OPEN"],
      [channel.closed, "C0SHUT"],
    ] as const) {
      await db.insert(channelContexts).values({
        id: randomUUID(),
        workspaceId: ws,
        teamId: "T0TL",
        channelId,
      });
      await db.insert(conversations).values({
        id,
        workspaceId: ws,
        agentId,
        kind: "channel",
        teamId: "T0TL",
        channelId,
      });
    }
    await db.insert(conversations).values({
      id: channel.dm,
      workspaceId: ws,
      agentId,
      kind: "dm",
      personUserId: reader,
    });
    for (const [id, second, values] of [
      [session.edge, 0, {}],
      [session.open, 1, {}],
      [
        session.agent,
        2,
        {
          agentReleaseId: releaseId,
          createdByUserId: keeper,
          ...sessionPinColumns(),
        },
      ],
      [session.public, 3, { parentConversationId: channel.open }],
      [session.private, 4, { parentConversationId: channel.closed }],
      [session.dm, 5, { parentConversationId: channel.dm }],
      [session.preview, 6, { preview: true }],
      [session.linked, 7, {}],
    ] as const) {
      await db.insert(sessions).values({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: reader,
        createdAt: at(second),
        ...values,
      });
    }
    // Its creator's alone: the reader's session list does not show it.
    await db.insert(sessionShares).values({
      sessionId: session.agent,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
    });
    await db.insert(sessionLinks).values({
      id: randomUUID(),
      workspaceId: ws,
      ownerId: ws,
      sessionId: session.linked,
      installationId,
      surfaceBindingId: binding.C0SHUT as string,
      surfaceRef: "slack:T0TL:C0SHUT:1.0",
      channelId: "C0SHUT",
      threadId: "1.0",
      openedByTs: "1.0",
      agentId,
      releaseId,
    });
    const sequences = new Map<string, number>();
    for (const [name, sessionId, status, second] of [
      ["edge", session.edge, "completed", 100],
      ["late", session.edge, "completed", 101],
      ["done", session.open, "completed", 10],
      ["failed", session.open, "failed", 20],
      ["stopped", session.open, "interrupted", 30],
      ["running", session.open, "running", null],
      ["agent", session.agent, "completed", 16],
      ["private", session.private, "completed", 11],
      ["dm", session.dm, "completed", 13],
      ["preview", session.preview, "completed", 14],
      ["linked", session.linked, "completed", 15],
    ] as const) {
      const sequence = (sequences.get(sessionId) ?? 0) + 1;
      sequences.set(sessionId, sequence);
      const [row] = await db
        .insert(turns)
        .values({
          sessionId,
          sequence,
          message: "a message the timeline never shows",
          status,
          endedAt: second === null ? null : at(second),
        })
        .returning({ id: turns.id });
      turnId[name] = String(row?.id);
    }
    for (const [id, sessionId, turn, second] of [
      [requestId.open, session.open, "running", 40],
      [requestId.public, session.public, "running", 3],
      [requestId.private, session.private, "private", 12],
    ] as const) {
      await db.insert(pendingRequests).values({
        requestId: id,
        sessionId,
        turnId: Number(turnId[turn]),
        attemptId: "attempt-1",
        kind: "question",
        payload: { questions: [] },
        inputHash: "h",
        expiresAt: new Date(Date.now() + 3_600_000),
        createdAt: at(second),
      });
    }
    for (const [id, conversationId, decision, second] of [
      [reply.open, channel.open, "reply", 50],
      [reply.closed, channel.closed, "reply", 51],
      [reply.dm, channel.dm, "reply", 52],
      [reply.silent, channel.open, "no_reply", 53],
    ] as const) {
      await db.insert(conversationTurns).values({
        id: id as ConversationTurnId,
        workspaceId: ws,
        agentId,
        conversationId: conversationId as ConversationId,
        origin: "m2",
        state: "decided",
        decision,
        answerText: "an answer the timeline never shows",
        requesterKind: "user",
        requesterId: reader,
        endedAt: at(second),
      });
    }
  }, 60_000);

  afterAll(() => client.close());

  const window = (over: Partial<TimelineWindow> = {}): TimelineWindow => ({
    workspaceId: ws,
    since: iso(0),
    until: iso(100),
    agentId: null,
    outcome: null,
    cursor: undefined,
    limit: 50,
    ...over,
  });
  const member: SessionViewer = {
    userId: reader,
    apiKeyId: null,
    agentIds: [],
  };
  // The widest reader: in the private channel, and the agent's manager.
  const admin: SessionViewer = {
    userId: keeper,
    apiKeyId: null,
    agentIds: [],
    privateChannels: [channel.closed],
  };
  const store = () => createPostgresTimelineStore(db);
  const events = async (viewer: SessionViewer, over = {}) =>
    (
      await store().sessionEvents({
        ...window(over),
        viewer: { ...viewer, agentIds: [agentId] },
      })
    ).map(({ item }) => [item.kind, item.id, item.at]);
  // In every channel and the DM's own person, which the timeline never uses.
  const seesAll = (userId: string): ConversationViewer => ({
    userId,
    agentIds: [agentId],
    presentIn: [channel.closed],
  });
  const replies = async (
    userId: string,
    everyAgent: boolean,
    over = {},
    viewer: Partial<ConversationViewer> = {},
  ) =>
    (
      await store().conversationReplies({
        ...window(over),
        userId,
        everyAgent,
        viewer: { ...seesAll(userId), ...viewer },
      })
    ).map(({ item }) => item.id);

  test("lists a reader's events newest first, kind then id breaking a tie, inside (since, until]", async () => {
    expect(await events(member)).toEqual([
      ["turn_ended", turnId.edge, iso(100)],
      ["input_requested", requestId.open, iso(40)],
      ["turn_ended", turnId.stopped, iso(30)],
      ["turn_ended", turnId.failed, iso(20)],
      ["turn_ended", turnId.done, iso(10)],
      ["session_started", session.public, iso(3)],
      ["input_requested", requestId.public, iso(3)],
      ["session_started", session.open, iso(1)],
    ]);
  });

  test("a turn's end reads as its outcome, and the outcome filter keeps those turns alone", async () => {
    const outcomes = (
      await store().sessionEvents({ ...window(), viewer: member })
    ).flatMap(({ item }) =>
      item.kind === "turn_ended" ? [[item.id, item.outcome]] : [],
    );
    expect(outcomes).toEqual([
      [turnId.edge, "succeeded"],
      [turnId.stopped, "stopped"],
      [turnId.failed, "failed"],
      [turnId.done, "succeeded"],
    ]);
    expect(await events(member, { outcome: "failed" })).toEqual([
      ["turn_ended", turnId.failed, iso(20)],
    ]);
    expect(await replies(keeper, true, { outcome: "failed" })).toEqual([]);
  });

  test("a session the reader cannot see in the session list is left out", async () => {
    const ids = (await events(member)).map(([, id]) => id);
    expect(ids).not.toContain(session.agent);
    expect(ids).not.toContain(turnId.agent);
    expect(await events(admin, { agentId })).toEqual([
      ["turn_ended", turnId.agent, iso(16)],
      ["session_started", session.agent, iso(2)],
    ]);
  });

  test("an owner in the private channel reads no event of a private channel or a DM", async () => {
    const hidden = [
      session.private,
      session.dm,
      session.linked,
      turnId.private,
      turnId.dm,
      turnId.linked,
      requestId.private,
    ];
    const ids = (await events(admin)).map(([, id]) => id);
    expect(ids.filter((id) => hidden.includes(id as string))).toEqual([]);
    expect(await replies(keeper, true)).toEqual([reply.open]);
  });

  test("a preview session is left out", async () => {
    const ids = (await events(admin)).map(([, id]) => id);
    expect(ids).not.toContain(session.preview);
    expect(ids).not.toContain(turnId.preview);
  });

  test("a session the cleanup of unused sessions hid is left out until it is restored", async () => {
    const shown = await events(member);
    const ofPublic = [session.public, requestId.public];
    expect(shown.map(([, id]) => id)).toEqual(expect.arrayContaining(ofPublic));
    try {
      for (const state of ["deleted", "purging", "purged"] as const) {
        await seedSessionCleanup(db, {
          sessionId: session.public,
          workspaceId: ws,
          state,
        });
        expect(await events(member), state).toEqual(
          shown.filter(([, id]) => !ofPublic.includes(id as string)),
        );
      }
      for (const state of ["notified", "restored"] as const) {
        await seedSessionCleanup(db, {
          sessionId: session.public,
          workspaceId: ws,
          state,
        });
        expect(await events(member), state).toEqual(shown);
      }
    } finally {
      await clearSessionCleanup(db, session.public);
    }
  });

  test("a channel reply shows to every agent's reader or to the agent's live owner alone", async () => {
    expect(await replies(keeper, false)).toEqual([reply.open]);
    expect(await replies(reader, false)).toEqual([]);
    expect(await replies(reader, true)).toEqual([reply.open]);
    expect(await replies(reader, true, { agentId: randomUUID() })).toEqual([]);
  });

  test("a channel reply shows only where its reader sees the conversation", async () => {
    const guest = (publicIn: string[]) =>
      replies(keeper, true, {}, { guest: { publicIn, dms: true } });
    expect(await guest([channel.open])).toEqual([reply.open]);
    expect(await guest([])).toEqual([]);
    expect(await replies(keeper, true, {}, { agentIds: [] })).toEqual([]);
  });

  test("pages one event at a time through the same order, whatever kind the cursor names", async () => {
    const whole = await store().sessionEvents({ ...window(), viewer: member });
    const paged: TimelineEvent[] = [];
    let cursor: string | undefined;
    for (let page = 0; page <= whole.length; page += 1) {
      const [next] = await store().sessionEvents({
        ...window({ cursor, limit: 1 }),
        viewer: member,
      });
      if (next === undefined) break;
      paged.push(next);
      cursor = store().cursorOf(next.position);
    }
    expect(paged.map(({ item }) => item.id)).toEqual(
      whole.map(({ item }) => item.id),
    );
    const afterReply = store().cursorOf({
      at: `${iso(40).slice(0, -1)}000Z`,
      kind: "conversation_replied",
      id: randomUUID(),
    });
    expect((await events(member, { cursor: afterReply }))[0]).toEqual([
      "turn_ended",
      turnId.stopped,
      iso(30),
    ]);
  });

  test("a cursor this list did not hand out is refused", async () => {
    await expect(
      store().sessionEvents({ ...window({ cursor: "nope" }), viewer: member }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  // Each is well formed, so only the database's cast finds it wrong.
  const refusedByBoth = async (at: string, id = "1") => {
    const cursor = store().cursorOf({ at, kind: "turn_ended", id });
    await expect(
      store().sessionEvents({ ...window({ cursor }), viewer: member }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    await expect(
      store().conversationReplies({
        ...window({ cursor }),
        viewer: seesAll(keeper),
        userId: keeper,
        everyAgent: true,
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  };

  test("a cursor at month 13 is refused, not a storage failure", async () => {
    await refusedByBoth("2026-13-01T00:00:00.000000Z");
  });

  test("a cursor at February 30 is refused, not a storage failure", async () => {
    await refusedByBoth("2026-02-30T00:00:00.000000Z");
  });

  test("a cursor at hour 25 is refused, not a storage failure", async () => {
    await refusedByBoth("2026-10-12T25:00:00.000000Z");
  });

  test("a cursor in year 0000 is refused, not a storage failure", async () => {
    await refusedByBoth("0000-01-01T00:00:00.000000Z");
  });

  test("a cursor whose id carries NUL is refused, not a storage failure", async () => {
    await refusedByBoth(`${iso(40).slice(0, -1)}000Z`, "1\u00002");
  });

  test("an item carries its session's title only to a reader of the session, and none once withheld", async () => {
    const source = { team_id: "T0TL", channel_id: "C0OPEN", ts: "7.0" };
    await db
      .update(sessions)
      .set({ title: "open work", titleSource: "derived" })
      .where(eq(sessions.id, session.open));
    await db
      .update(sessions)
      .set({ title: "private session" })
      .where(eq(sessions.id, session.agent));
    await db
      .update(sessions)
      .set({ title: "private channel" })
      .where(eq(sessions.id, session.private));
    const titles = async (viewer: SessionViewer) => [
      ...new Set(
        (await store().sessionEvents({ ...window(), viewer }))
          .map(({ item }) => item.session_title)
          .filter((title) => title !== null),
      ),
    ];

    expect(await titles(member)).toEqual(["open work"]);
    // The agent's manager sees the private session, and no one a private channel's.
    expect((await titles(admin)).sort()).toEqual([
      "open work",
      "private session",
    ]);

    await db
      .update(turns)
      .set({ sources: { direct: [source], inherited: [] } })
      .where(eq(turns.id, Number(turnId.done)));
    await db.insert(deletedSources).values({
      workspaceId: ws,
      teamId: source.team_id,
      channelId: source.channel_id,
      ts: source.ts,
      deletedAt: at(60),
    });
    expect(await titles(member)).toEqual([]);
  });

  // Keeps the timeline from naming an agent the session list does not name.
  test("an agent the reader may no longer use is not named, nor found by its id", async () => {
    const shown = async (filter = {}) =>
      (
        await store().sessionEvents({
          ...window(filter),
          viewer: { userId: reader, apiKeyId: null, agentIds: [] },
        })
      ).map(({ item }) => item.agent?.id ?? null);
    const madeBy = (userId: string) =>
      db
        .update(sessions)
        .set({ createdByUserId: userId })
        .where(eq(sessions.id, session.agent));
    await madeBy(reader);
    const before = await shown();
    expect(before).toContain(agentId);
    expect(await shown({ agentId })).not.toEqual([]);

    await db
      .insert(agentUsage)
      .values({ agentId, workspaceId: ws, scope: "private" });
    expect(await shown()).toEqual(before.map(() => null));
    expect(await shown({ agentId })).toEqual([]);
    await madeBy(keeper);
    await db.delete(agentUsage).where(eq(agentUsage.agentId, agentId));
  });

  test("an item carries ids, the agent, the time and the title, no other text", async () => {
    const [ended] = await store().sessionEvents({
      ...window({ agentId }),
      viewer: admin,
    });
    expect(Object.keys(ended?.item ?? {}).sort()).toEqual([
      "agent",
      "at",
      "id",
      "kind",
      "outcome",
      "request_kind",
      "session_id",
      "session_title",
    ]);
    expect(ended?.item.agent).toEqual({ id: agentId, name: "fixture agent" });
    const [answered] = await store().conversationReplies({
      ...window(),
      viewer: seesAll(keeper),
      userId: keeper,
      everyAgent: true,
    });
    expect(answered?.item).toEqual({
      id: reply.open,
      kind: "conversation_replied",
      at: iso(50),
      agent: { id: agentId, name: "fixture agent" },
      session_id: null,
      session_title: null,
      outcome: null,
      request_kind: null,
    });
  });
});
